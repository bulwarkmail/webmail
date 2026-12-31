import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const apiFetch = vi.hoisted(() => vi.fn());

vi.mock('@/lib/browser-navigation', () => ({ apiFetch }));

import { readLocalSettingStamps } from '../settings-sync';
import { useSettingsStore } from '../settings-store';
import { useTemplateStore } from '../template-store';
import { useCalendarStore } from '../calendar-store';
import { useLocaleStore } from '../locale-store';
import { useAccountStore } from '../account-store';
import { noteSignedOutChoice, signedOutChoices } from '@/lib/signed-out-choices';
import { mergeStoredSettingStamps } from '@/lib/settings-sync-stamps';
import { DEFAULT_SEARCH_FILTERS, sanitizeSavedSearches, type SavedSearch } from '@/lib/jmap/search-utils';

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

/** The settings the server has stored; null for an account without any yet. */
function serverReturns(settings: Record<string, unknown> | null) {
  apiFetch.mockImplementation(async (_url: string, init?: RequestInit) => json(init?.method === 'POST' ? { ok: true } : { settings }));
}

// Each describe sets the server up as it needs; what one leaves in storage
// (stamps, the owner of the settings on screen) must not reach the next.
beforeEach(() => {
  localStorage.clear();
});

describe('settings sync debounce', () => {
  beforeEach(() => {
    apiFetch.mockReset();
    apiFetch.mockResolvedValue(json({ ok: true }));
    useSettingsStore.getState().disableSync();
    useSettingsStore.setState({ sendDelaySeconds: 0, settingsSyncDisabled: false });
    useTemplateStore.setState({ templates: [], recentTemplateIds: [], deletedTemplateIds: {} });
    useCalendarStore.setState({ icalSubscriptions: [], deletedSubscriptionIds: {} });
  });

  it('flushes a pending snapshot for the account that scheduled it', async () => {
    const settings = useSettingsStore.getState();
    settings.enableSync('a@example.com', 'https://mail-a.example.com');
    settings.updateSetting('sendDelaySeconds', 10);

    await useSettingsStore.getState().flushSync();

    expect(apiFetch).toHaveBeenCalledTimes(1);
    const request = apiFetch.mock.calls[0][1] as RequestInit;
    expect(JSON.parse(request.body as string)).toMatchObject({
      username: 'a@example.com',
      serverUrl: 'https://mail-a.example.com',
      settings: { sendDelaySeconds: 10 },
    });
  });

  it('does not rewrite a pending account snapshot after another account becomes active', async () => {
    const settings = useSettingsStore.getState();
    settings.enableSync('a@example.com', 'https://mail-a.example.com');
    settings.updateSetting('sendDelaySeconds', 10);

    const flush = useSettingsStore.getState().flushSync();
    useSettingsStore.getState().disableSync();
    useSettingsStore.getState().enableSync('b@example.com', 'https://mail-b.example.com');
    useSettingsStore.getState().updateSetting('sendDelaySeconds', 30);
    await flush;

    const request = apiFetch.mock.calls[0][1] as RequestInit;
    expect(JSON.parse(request.body as string)).toMatchObject({
      username: 'a@example.com',
      settings: { sendDelaySeconds: 10 },
    });
  });
});

describe('template sync (#825)', () => {
  beforeEach(() => {
    apiFetch.mockReset();
    apiFetch.mockResolvedValue(json({ ok: true }));
    useSettingsStore.getState().disableSync();
    useSettingsStore.setState({ settingsSyncDisabled: false });
    useTemplateStore.setState({ templates: [], recentTemplateIds: [], deletedTemplateIds: {} });
  });

  it('schedules a sync when a template is created and includes it in the payload', async () => {
    useSettingsStore.getState().enableSync('a@example.com', 'https://mail-a.example.com');
    const created = useTemplateStore.getState().addTemplate({
      name: 'Greeting',
      subject: 'Hi',
      body: 'Hello there',
      category: '',
      isFavorite: false,
    });

    await useSettingsStore.getState().flushSync();

    expect(apiFetch).toHaveBeenCalledTimes(1);
    const request = apiFetch.mock.calls[0][1] as RequestInit;
    const body = JSON.parse(request.body as string);
    expect(body.settings.templates).toHaveLength(1);
    expect(body.settings.templates[0]).toMatchObject({ id: created.id, name: 'Greeting' });
    expect(body.settings.deletedTemplateIds).toEqual({});
  });

  it('does not schedule a sync for template changes when sync is user-disabled', async () => {
    useSettingsStore.getState().enableSync('a@example.com', 'https://mail-a.example.com');
    useSettingsStore.setState({ settingsSyncDisabled: true });
    // Flipping the toggle itself schedules one sync (so the server learns of
    // the opt-out) - flush it so the assertion below only sees template work.
    await useSettingsStore.getState().flushSync();
    apiFetch.mockClear();

    useTemplateStore.getState().addTemplate({
      name: 'Greeting',
      subject: '',
      body: '',
      category: '',
      isFavorite: false,
    });
    await useSettingsStore.getState().flushSync();

    expect(apiFetch).not.toHaveBeenCalled();
  });

  it('merges server-loaded templates instead of replacing local ones', () => {
    const local = useTemplateStore.getState().addTemplate({
      name: 'Local only',
      subject: '',
      body: '',
      category: '',
      isFavorite: false,
    });

    const ok = useSettingsStore.getState().importSettings(
      JSON.stringify({
        templates: [{
          id: 'remote-1',
          name: 'From server',
          subject: '',
          body: '',
          category: '',
          isFavorite: false,
          createdAt: '2026-01-01T00:00:00Z',
          updatedAt: '2026-01-01T00:00:00Z',
        }],
        deletedTemplateIds: {},
      }),
      { serverAccountId: 'acct-1' }
    );

    expect(ok).toBe(true);
    const ids = useTemplateStore.getState().templates.map((t) => t.id).sort();
    expect(ids).toEqual([local.id, 'remote-1'].sort());
  });

  it('leaves local templates untouched when importing a pre-template settings blob', () => {
    useTemplateStore.getState().addTemplate({
      name: 'Keep me',
      subject: '',
      body: '',
      category: '',
      isFavorite: false,
    });

    const ok = useSettingsStore.getState().importSettings(
      JSON.stringify({ sendDelaySeconds: 10 }),
      { serverAccountId: 'acct-1' }
    );

    expect(ok).toBe(true);
    expect(useTemplateStore.getState().templates).toHaveLength(1);
  });

});

describe('template push after a server load', () => {
  const USER = 'a@example.com';
  const SERVER = 'https://mail-a.example.com';
  const remote = {
    id: 'remote-1',
    name: 'From server',
    subject: '',
    body: '',
    category: '',
    isFavorite: false,
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
  };

  function addLocal() {
    return useTemplateStore.getState().addTemplate({
      name: 'Local only', subject: '', body: '', category: '', isFavorite: false,
    });
  }

  async function login() {
    await useSettingsStore.getState().loadFromServer(USER, SERVER);
    useSettingsStore.getState().enableSync(USER, SERVER);
    await useSettingsStore.getState().flushSync();
    return apiFetch.mock.calls
      .map((call) => call[1] as RequestInit | undefined)
      .filter((init) => init?.method === 'POST')
      .map((init) => JSON.parse(init!.body as string));
  }

  beforeEach(() => {
    apiFetch.mockReset();
    useSettingsStore.getState().disableSync();
    useSettingsStore.setState({ settingsSyncDisabled: false });
    useTemplateStore.setState({ templates: [], recentTemplateIds: [], deletedTemplateIds: {} });
  });

  it('pushes a local template the server blob lacks', async () => {
    serverReturns({ templates: [remote], deletedTemplateIds: {} });
    const local = addLocal();

    const pushes = await login();

    expect(pushes).toHaveLength(1);
    const ids = pushes[0].settings.templates.map((t: { id: string }) => t.id).sort();
    expect(ids).toEqual([local.id, 'remote-1'].sort());
  });

  it('pushes local templates when the server has no blob yet', async () => {
    serverReturns(null);
    addLocal();

    const pushes = await login();

    expect(pushes).toHaveLength(1);
    expect(pushes[0].settings.templates).toHaveLength(1);
  });

  it('does not push when the server blob already matches', async () => {
    serverReturns({ templates: [remote], deletedTemplateIds: {} });

    expect(await login()).toHaveLength(0);
  });

  it('does not push when the user turned sync off', async () => {
    serverReturns({ templates: [], deletedTemplateIds: {}, settingsSyncDisabled: true });
    addLocal();

    expect(await login()).toHaveLength(0);
  });
});

describe('calendar subscription sync', () => {
  beforeEach(() => {
    apiFetch.mockReset();
    apiFetch.mockResolvedValue(json({ ok: true }));
    useSettingsStore.getState().disableSync();
    useSettingsStore.setState({ settingsSyncDisabled: false });
    useCalendarStore.setState({ icalSubscriptions: [], deletedSubscriptionIds: {} });
  });

  it('merges server-loaded subscriptions instead of replacing local ones', () => {
    useCalendarStore.setState({
      icalSubscriptions: [{
        id: 'local-1',
        url: 'https://example.com/local.ics',
        calendarId: 'cal-local',
        name: 'Local',
        color: '#3b82f6',
        refreshInterval: 60,
        lastRefreshed: null,
      }],
    });

    const ok = useSettingsStore.getState().importSettings(
      JSON.stringify({
        icalSubscriptions: [{
          id: 'remote-1',
          url: 'https://example.com/remote.ics',
          calendarId: 'cal-remote',
          name: 'Remote',
          color: '#ef4444',
          refreshInterval: 60,
          lastRefreshed: null,
        }],
        deletedSubscriptionIds: {},
      }),
      { serverAccountId: 'acct-1' }
    );

    expect(ok).toBe(true);
    const ids = useCalendarStore.getState().icalSubscriptions.map((s) => s.id).sort();
    expect(ids).toEqual(['local-1', 'remote-1']);
  });

  it('leaves local subscriptions untouched when importing a pre-subscription settings blob', () => {
    useCalendarStore.setState({
      icalSubscriptions: [{
        id: 'keep-1',
        url: 'https://example.com/keep.ics',
        calendarId: 'cal-keep',
        name: 'Keep',
        color: '#3b82f6',
        refreshInterval: 60,
        lastRefreshed: null,
      }],
    });

    const ok = useSettingsStore.getState().importSettings(
      JSON.stringify({ sendDelaySeconds: 10 }),
      { serverAccountId: 'acct-1' }
    );

    expect(ok).toBe(true);
    expect(useCalendarStore.getState().icalSubscriptions).toHaveLength(1);
  });

  it('round-trips subscriptions through exportSettings', () => {
    useCalendarStore.setState({
      icalSubscriptions: [{
        id: 'export-1',
        url: 'https://example.com/export.ics',
        calendarId: 'cal-export',
        name: 'Exported Sub',
        color: '#3b82f6',
        refreshInterval: 60,
        lastRefreshed: null,
      }],
    });

    const exported = JSON.parse(useSettingsStore.getState().exportSettings());
    expect(exported.icalSubscriptions).toHaveLength(1);
    expect(exported.icalSubscriptions[0].name).toBe('Exported Sub');
    expect(exported.deletedSubscriptionIds).toEqual({});
  });

  const sub = (id: string, owner?: string) => ({
    id, url: `https://example.com/${id}.ics`, calendarId: `cal-${id}`, name: id,
    color: '#3b82f6', refreshInterval: 60, lastRefreshed: null, owner,
  });

  it('pushes only the active login\'s subscriptions into its server blob', async () => {
    useSettingsStore.getState().enableSync('Alice@Example.com', 'https://mail.example.com/');
    // Secret feed URLs of another login must not land in this login's blob,
    // and unowned (pre-owner) entries are claimed locally before they sync.
    useCalendarStore.setState({
      icalSubscriptions: [
        sub('mine', 'https://mail.example.com|alice@example.com'),
        sub('bobs', 'https://other.example.org|bob@example.org'),
        sub('unowned'),
      ],
    });

    await useSettingsStore.getState().flushSync();

    const body = JSON.parse((apiFetch.mock.calls[0][1] as RequestInit).body as string);
    expect(body.settings.icalSubscriptions.map((s: { id: string }) => s.id)).toEqual(['mine']);
  });

  it('ignores other logins\' subscriptions in a server blob written before owners were synced', async () => {
    apiFetch.mockResolvedValueOnce(new Response(JSON.stringify({
      settings: {
        icalSubscriptions: [
          sub('mine', 'https://mail.example.com|alice@example.com'),
          sub('bobs', 'https://other.example.org|bob@example.org'),
          sub('unowned'),
        ],
        deletedSubscriptionIds: {},
      },
    }), { status: 200, headers: { 'Content-Type': 'application/json' } }));

    await useSettingsStore.getState().loadFromServer('alice@example.com', 'https://mail.example.com');

    // Unowned entries stay: calendar-store only adopts them once their
    // calendar id and name are found in this login's account.
    const ids = useCalendarStore.getState().icalSubscriptions.map((s) => s.id).sort();
    expect(ids).toEqual(['mine', 'unowned']);
  });

  it('does not push settings when only calendar view state changes', async () => {
    useSettingsStore.getState().enableSync('a@example.com', 'https://mail-a.example.com');
    await useSettingsStore.getState().flushSync();
    apiFetch.mockClear();

    useCalendarStore.setState({ selectedDate: new Date('2026-05-01T00:00:00Z'), isLoadingEvents: true });
    useCalendarStore.setState({ isLoadingEvents: false, events: [] });
    await useSettingsStore.getState().flushSync();

    expect(apiFetch).not.toHaveBeenCalled();
  });
});

// Settings > Calendar > Default view is the calendar store's view; it goes to
// the user's other devices with the synced settings (#1953).
describe('calendar view sync', () => {
  const USER = 'a@example.com';
  const SERVER = 'https://mail-a.example.com';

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

// An export file or a server copy is JSON from outside this page: a name
// every object has (toString, constructor, __proto__) is no setting.

describe('importing a settings blob', () => {
  it('takes only the settings, not names every object has', () => {
    const ok = useSettingsStore.getState().importSettings('{"toString":"x","constructor":1,"__proto__":{"polluted":true},"showPreview":false}');
    expect(ok).toBe(true);
    const state = useSettingsStore.getState() as unknown as Record<string, unknown>;
    expect(state.showPreview).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(state, 'toString')).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(state, 'constructor')).toBe(false);
    expect(state.polluted).toBeUndefined();
    expect(Object.getPrototypeOf(state)).toBe(Object.prototype);
  });
});

// An account whose stored settings predate the merged mailbox.
const STORED = { enableUnifiedMailbox: false, unifiedCrossAccount: false, enableCrossAllView: false, sendDelaySeconds: 30 };

function serverAnswers(settings: Record<string, unknown>) {
  apiFetch.mockResolvedValue(new Response(JSON.stringify({ settings }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  }));
}

describe('views spanning every account across an account switch', () => {
  afterEach(() => {
    useAccountStore.setState({ accounts: [], activeAccountId: null });
  });

  beforeEach(() => {
    apiFetch.mockReset();
    useSettingsStore.getState().disableSync();
    useSettingsStore.setState({
      enableUnifiedMailbox: true,
      unifiedCrossAccount: true,
      enableCrossAllView: true,
      sendDelaySeconds: 0,
    });
    // What an earlier load left, not changes made on this device.
    localStorage.removeItem('settings-sync-stamps');
  });

  it('keeps the device\'s merged-mailbox choice when another of its logins loads its settings', async () => {
    useAccountStore.setState({ accounts: [{ id: 'a' }, { id: 'b' }] as never });
    serverAnswers(STORED);

    await useSettingsStore.getState().loadFromServer('b@example.com', 'https://mail-b.example.com');

    const s = useSettingsStore.getState();
    expect(s.enableUnifiedMailbox).toBe(true);
    expect(s.unifiedCrossAccount).toBe(true);
    expect(s.enableCrossAllView).toBe(true);
    // Everything else still follows the account.
    expect(s.sendDelaySeconds).toBe(30);
  });

  it('keeps them when the switch starts from the other account\'s settings', async () => {
    useAccountStore.setState({ accounts: [{ id: 'a' }, { id: 'b' }] as never });
    // The settings on screen are account a's; b's copy does not name the views at all.
    window.localStorage.setItem('settings-sync-owner', 'a@example.com@mail-a.example.com');
    serverAnswers({ sendDelaySeconds: 30 });

    await useSettingsStore.getState().loadFromServer('b@example.com', 'https://mail-b.example.com');

    const s = useSettingsStore.getState();
    expect(s.enableUnifiedMailbox).toBe(true);
    expect(s.unifiedCrossAccount).toBe(true);
    expect(s.sendDelaySeconds).toBe(30);
  });

  it.each(['empty', 'older', 'configured', 'offline', '503'] as const)('keeps custom views from another login when switching to a login with %s settings', async (kind) => {
    const a = 'a@example.com@mail-a.example.com';
    const b = 'b@example.com@mail-b.example.com';
    const invoices = [{ name: 'Invoices', mailboxIds: ['receipts'] }];
    const bills = [{ name: 'Invoices', mailboxIds: ['bills'] }];
    useAccountStore.setState({ accounts: [{ id: a }, { id: b }] as never });
    localStorage.setItem('settings-sync-owner', a);
    useSettingsStore.setState({ customUnifiedFolders: { [a]: invoices, removed: bills } });
    if (kind === 'offline') apiFetch.mockRejectedValue(new Error('offline'));
    else if (kind === '503') apiFetch.mockResolvedValue(Response.json({}, { status: 503 }));
    else if (kind === 'empty') apiFetch.mockResolvedValue(Response.json({ settings: null }));
    else serverAnswers(kind === 'older' ? STORED : { customUnifiedFolders: { [a]: [], [b]: bills } });

    await useSettingsStore.getState().loadFromServer('b@example.com', 'https://mail-b.example.com');

    expect(useSettingsStore.getState().customUnifiedFolders).toEqual({
      [a]: invoices, ...(kind === 'configured' ? { [b]: bills } : {}),
    });
  });

  it.each(['all', 'active', 'other', 'expired'] as const)('keeps only signed-in custom views after a failed switch and sign-out (%s)', async (leaving) => {
    const a = 'a@example.com@mail-a.example.com';
    const b = 'b@example.com@mail-b.example.com';
    const invoices = [{ name: 'Invoices', mailboxIds: ['receipts'] }];
    const bills = [{ name: 'Bills', mailboxIds: ['bills'] }];
    useAccountStore.setState({
      accounts: [{ id: a, rememberMe: true }, { id: b, rememberMe: true }] as never,
      activeAccountId: b,
    });
    localStorage.setItem('settings-sync-owner', a);
    useSettingsStore.setState({ customUnifiedFolders: { [a]: invoices, [b]: bills } });
    apiFetch.mockResolvedValue(Response.json({}, { status: 503 }));
    await useSettingsStore.getState().loadFromServer('b@example.com', 'https://mail-b.example.com');
    expect(useSettingsStore.getState().customUnifiedFolders).toEqual({ [a]: invoices, [b]: bills });

    if (leaving === 'all') {
      useAccountStore.getState().removeAccount(b);
      useAccountStore.getState().removeAccount(a);
      useSettingsStore.getState().forgetSyncedSettings();
    } else if (leaving === 'active') {
      useAccountStore.getState().removeAccount(b);
      serverAnswers(STORED);
      await useSettingsStore.getState().loadFromServer('a@example.com', 'https://mail-a.example.com');
    } else if (leaving === 'expired') {
      useAccountStore.getState().requireSignIn(a);
    } else {
      useAccountStore.getState().removeAccount(a);
    }

    const expected = leaving === 'all' ? {} : leaving === 'active' ? { [a]: invoices } : { [b]: bills };
    expect(useSettingsStore.getState().customUnifiedFolders).toEqual(expected);
    expect(JSON.parse(localStorage.getItem('settings-storage')!).state.customUnifiedFolders).toEqual(expected);
  });

  it('ignores a settings reply for a login that left while it was loading', async () => {
    const a = 'a@example.com@mail-a.example.com';
    const b = 'b@example.com@mail-b.example.com';
    const invoices = [{ name: 'Invoices', mailboxIds: ['receipts'] }];
    useAccountStore.setState({ accounts: [{ id: a }, { id: b }] as never });
    useSettingsStore.setState({ customUnifiedFolders: { [a]: invoices } });
    serverAnswers({ customUnifiedFolders: { [b]: invoices } });
    const load = useSettingsStore.getState().loadFromServer('b@example.com', 'https://mail-b.example.com');
    useAccountStore.getState().removeAccount(b);
    await load;
    expect(useSettingsStore.getState().customUnifiedFolders).toEqual({ [a]: invoices });
  });

  it('keeps the last edit queued for the login that leaves', async () => {
    const a = 'a@example.com@mail-a.example.com';
    const invoices = [{ name: 'Invoices', mailboxIds: ['receipts'] }];
    useAccountStore.setState({ accounts: [{ id: a }] as never });
    apiFetch.mockResolvedValue(json({ ok: true }));
    useSettingsStore.getState().enableSync('a@example.com', 'https://mail-a.example.com');
    try {
      useSettingsStore.setState({ customUnifiedFolders: { [a]: invoices } });
      useAccountStore.getState().removeAccount(a);
      await useSettingsStore.getState().flushSync();
      expect(JSON.parse(apiFetch.mock.calls.at(-1)![1].body).settings.customUnifiedFolders).toEqual({ [a]: invoices });
      expect(useSettingsStore.getState().customUnifiedFolders).toEqual({});
    } finally {
      useSettingsStore.getState().disableSync();
    }
  });

  it('exports only the current login’s custom views and clears them on sign-out', () => {
    const a = 'a@example.com@mail-a.example.com';
    const invoices = [{ name: 'Invoices', mailboxIds: ['receipts'] }];
    useSettingsStore.getState().enableSync('a@example.com', 'https://mail-a.example.com');
    try {
      useSettingsStore.setState({ customUnifiedFolders: { [a]: invoices, b: invoices } });
      const copy = JSON.parse(useSettingsStore.getState().exportSettings({ forSync: true }));
      expect(copy.customUnifiedFolders).toEqual({ [a]: invoices });
    } finally {
      useSettingsStore.getState().disableSync();
      useSettingsStore.getState().forgetSyncedSettings();
    }
    expect(useSettingsStore.getState().customUnifiedFolders).toEqual({});
  });

  it('takes them from the server on a device\'s first login', async () => {
    useAccountStore.setState({ accounts: [{ id: 'a' }] as never });
    serverAnswers(STORED);

    await useSettingsStore.getState().loadFromServer('a@example.com', 'https://mail-a.example.com');

    expect(useSettingsStore.getState().enableUnifiedMailbox).toBe(false);
    expect(useSettingsStore.getState().unifiedCrossAccount).toBe(false);
  });
});

describe('one browser, several people', () => {
  // #1185: settings-storage is one store for the whole browser. After signing
  // out of A, an account B without server settings showed A's tags, templates
  // and preferences, and the next push wrote them into B's server file.

  const A = { username: 'a@example.com', serverUrl: 'https://mail.example.com' };
  const B = { username: 'b@example.com', serverUrl: 'https://mail.example.com' };
  const SECRET_TAG = { id: 'customer-x', label: 'Customer X', color: 'red' };

  /** Server files by username; a missing entry means "no settings yet". */
  let serverFiles: Record<string, unknown> = {};
  let failLoads = false;

  function posted(): Array<{ username: string; settings: Record<string, unknown> }> {
    return apiFetch.mock.calls
      .filter(([, init]) => (init as RequestInit | undefined)?.method === 'POST')
      .map(([, init]) => JSON.parse((init as RequestInit).body as string));
  }

  async function signIn(account: typeof A) {
    const settings = useSettingsStore.getState();
    await settings.loadFromServer(account.username, account.serverUrl).finally(() => {
      useSettingsStore.getState().enableSync(account.username, account.serverUrl);
    });
  }

  async function signOut() {
    await useSettingsStore.getState().flushSync();
    useSettingsStore.getState().disableSync();
    useSettingsStore.getState().forgetSyncedSettings();
  }

  /** Signed in as A, with a custom tag and a template that reached A's file. */
  async function setUpAccountA() {
    serverFiles[A.username] = { emailKeywords: [SECRET_TAG], fontSize: 'large' };
    await signIn(A);
    useTemplateStore.getState().addTemplate({
      name: 'A only', subject: '', body: '', category: '', isFavorite: false,
    });
    await useSettingsStore.getState().flushSync();
    expect(useSettingsStore.getState().emailKeywords).toEqual([SECRET_TAG]);
  }

  beforeEach(async () => {
    localStorage.clear();
    serverFiles = {};
    failLoads = false;
    apiFetch.mockReset();
    apiFetch.mockImplementation(async (_url: string, init?: RequestInit) => {
      if (init?.method === 'POST') return json({ ok: true });
      if (failLoads) return json({ error: 'boom' }, 500);
      const username = (init?.headers as Record<string, string>)['x-settings-username'];
      return json({ settings: serverFiles[username] ?? null });
    });
    useSettingsStore.getState().disableSync();
    useSettingsStore.getState().resetToDefaults();
    // The reset is the test's clean slate, not a change made on this device.
    localStorage.removeItem('settings-sync-stamps');
    useTemplateStore.setState({ templates: [], recentTemplateIds: [], deletedTemplateIds: {} });
  });

  describe('switching people in one browser (#1185)', () => {
    it('starts the next account from defaults after a sign-out', async () => {
      await setUpAccountA();
      await signOut();

      expect(useSettingsStore.getState().emailKeywords).not.toContainEqual(SECRET_TAG);
      expect(useTemplateStore.getState().templates).toEqual([]);

      apiFetch.mockClear();
      await signIn(B);
      useSettingsStore.getState().updateSetting('sendDelaySeconds', 10);
      await useSettingsStore.getState().flushSync();

      const pushes = posted();
      expect(pushes.map((p) => p.username)).toEqual([B.username]);
      expect(pushes[0].settings.emailKeywords).not.toContainEqual(SECRET_TAG);
      expect(pushes[0].settings.templates).toEqual([]);
      expect(pushes[0].settings.fontSize).toBe('medium');
    });

    it("drops A's state when B signs in without a sign-out in between", async () => {
      await setUpAccountA();
      useSettingsStore.getState().disableSync(); // e.g. the session expired

      apiFetch.mockClear();
      await signIn(B);
      useSettingsStore.getState().updateSetting('sendDelaySeconds', 10);
      await useSettingsStore.getState().flushSync();

      expect(useSettingsStore.getState().emailKeywords).not.toContainEqual(SECRET_TAG);
      const pushes = posted();
      expect(pushes.map((p) => p.username)).toEqual([B.username]);
      expect(pushes[0].settings.emailKeywords).not.toContainEqual(SECRET_TAG);
      expect(pushes[0].settings.templates).toEqual([]);
    });

    it("does not merge A's templates into B's server file", async () => {
      await setUpAccountA();
      useSettingsStore.getState().disableSync();
      serverFiles[B.username] = { fontSize: 'small', templates: [], deletedTemplateIds: {} };

      apiFetch.mockClear();
      await signIn(B);
      await useSettingsStore.getState().flushSync();

      expect(useTemplateStore.getState().templates).toEqual([]);
      expect(useSettingsStore.getState().emailKeywords).not.toContainEqual(SECRET_TAG);
      expect(useSettingsStore.getState().fontSize).toBe('small');
      expect(posted()).toEqual([]);
    });

    it("keeps sync off when B's settings cannot be loaded over A's", async () => {
      await setUpAccountA();
      useSettingsStore.getState().disableSync();
      failLoads = true;

      apiFetch.mockClear();
      await signIn(B);
      useSettingsStore.getState().updateSetting('sendDelaySeconds', 10);
      await useSettingsStore.getState().flushSync();

      expect(useSettingsStore.getState().emailKeywords).not.toContainEqual(SECRET_TAG);
      expect(posted()).toEqual([]);
    });

    it('lets the same account pick up where it left off', async () => {
      await setUpAccountA();
      useSettingsStore.getState().disableSync();
      failLoads = true;

      await signIn(A);
      useSettingsStore.getState().updateSetting('sendDelaySeconds', 10);
      await useSettingsStore.getState().flushSync();

      expect(useSettingsStore.getState().emailKeywords).toEqual([SECRET_TAG]);
      expect(posted().at(-1)?.username).toBe(A.username);
    });
  });

  describe('settings that never reached a server', () => {
    it('lets the first synced sign-in adopt the device settings', async () => {
      useSettingsStore.getState().addKeyword(SECRET_TAG);

      await signIn(A);
      expect(useSettingsStore.getState().emailKeywords).toContainEqual(SECRET_TAG);
      useSettingsStore.getState().updateSetting('sendDelaySeconds', 10);
      await useSettingsStore.getState().flushSync();
      expect(posted()[0].settings.emailKeywords).toContainEqual(SECRET_TAG);

      // From here on they live in A's file, so a sign-out may drop them.
      await signOut();
      expect(useSettingsStore.getState().emailKeywords).not.toContainEqual(SECRET_TAG);
    });

    it('keeps them on sign-out when sync was never used', () => {
      useSettingsStore.getState().addKeyword(SECRET_TAG);
      useSettingsStore.getState().forgetSyncedSettings();
      expect(useSettingsStore.getState().emailKeywords).toContainEqual(SECRET_TAG);
    });

    it('keeps them on sign-out when the user opted out of sync', async () => {
      await setUpAccountA();
      useSettingsStore.setState({ settingsSyncDisabled: true });
      await signOut();
      expect(useSettingsStore.getState().emailKeywords).toEqual([SECRET_TAG]);
    });

    it('keeps device-only settings through the reset', async () => {
      useSettingsStore.setState({ proInterface: true });
      await setUpAccountA();
      await signOut();
      expect(useSettingsStore.getState().proInterface).toBe(true);
    });
  });

  describe('choices made on the sign-in page', () => {
    // The visitor needed larger text and German to read the form. Signing in
    // as B on a device A last used without signing out starts from defaults,
    // and that must not take their own choices with it.
    async function chooseOnSignInPage() {
      useSettingsStore.getState().updateSetting('fontSize', 'xx-large');
      useSettingsStore.getState().updateSetting('underlineLinks', true);
      noteSignedOutChoice('fontSize', 'underlineLinks');
      useLocaleStore.getState().setLocale('de');
      noteSignedOutChoice('locale');
    }

    it("keeps them when B signs in over A's settings, and still drops A's", async () => {
      await setUpAccountA();
      useSettingsStore.getState().disableSync(); // e.g. the session expired
      await chooseOnSignInPage();

      serverFiles[B.username] = { fontSize: 'small', underlineLinks: false, locale: 'fr' };
      await signIn(B);

      const state = useSettingsStore.getState();
      expect(state.fontSize).toBe('xx-large');
      expect(state.underlineLinks).toBe(true);
      expect(useLocaleStore.getState().locale).toBe('de');
      expect(state.emailKeywords).not.toContainEqual(SECRET_TAG);
      // Taken over: the next sign-in of someone else starts clean again.
      expect(signedOutChoices()).toEqual([]);
    });

    it('keeps them for a new account without server settings', async () => {
      await setUpAccountA();
      useSettingsStore.getState().disableSync();
      await chooseOnSignInPage();

      await signIn(B);

      expect(useSettingsStore.getState().fontSize).toBe('xx-large');
      expect(useSettingsStore.getState().emailKeywords).not.toContainEqual(SECRET_TAG);
    });

    it('keeps them after a regular sign-out too', async () => {
      await setUpAccountA();
      await signOut();
      await chooseOnSignInPage();

      serverFiles[B.username] = { fontSize: 'small' };
      await signIn(B);

      expect(useSettingsStore.getState().fontSize).toBe('xx-large');
    });
  });
});

describe('saved searches', () => {
  // #1827: saved searches live in the synced settings, one list per login. The
  // search text can be private, so a login's server copy carries only its own
  // list, and a rename or delete made in one browser reaches the others.

  const A = { username: 'a@example.com', serverUrl: 'https://mail.example.com' };
  const LOGIN_A = 'a@example.com@mail.example.com';
  const LOGIN_B = 'b@example.com@mail.example.com';

  const { pluginFilter: _plugin, quick: _quick, ...filters } = DEFAULT_SEARCH_FILTERS;
  const saved = (id: string, name: string, query = 'invoice'): SavedSearch =>
    ({ id, name, query, mailboxId: '', filters: { ...filters, hasAttachment: true } });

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

  describe('an account the server has no settings of any more', () => {
    const signIn = async () => {
      await useSettingsStore.getState().loadFromServer(A.username, A.serverUrl);
      useSettingsStore.getState().enableSync(A.username, A.serverUrl);
      await useSettingsStore.getState().flushSync();
    };

    it('gets them again from the browser that holds its copy, though nothing changed here', async () => {
      await signIn();
      useSettingsStore.getState().updateSetting('density', 'compact');
      await useSettingsStore.getState().flushSync();
      useSettingsStore.getState().disableSync();
      apiFetch.mockClear();
      await signIn();
      expect(useSettingsStore.getState().density).toBe('compact');
      expect(lastPush()?.density).toBe('compact');
    });

    it('gets nothing from a browser that holds another account\'s, or never synced', async () => {
      await signIn();
      expect(lastPush()).toBeUndefined();
      useSettingsStore.getState().disableSync();
      // Editing while A is syncing would reclaim the browser's copy for A.
      localStorage.setItem('settings-sync-owner', LOGIN_B);
      useSettingsStore.setState({ density: 'compact' });
      expect(localStorage.getItem('settings-sync-owner')).toBe(LOGIN_B);
      apiFetch.mockClear();
      await signIn();
      expect(useSettingsStore.getState().density).not.toBe('compact');
      expect(lastPush()).toBeUndefined();
    });
  });

  // Each browser is a store and a storage of its own, all on one server that starts without the account's settings.
  describe('several browsers and tabs of an account the server has no settings of', () => {
    const B = { username: 'b@example.com', serverUrl: A.serverUrl };
    let stored: Record<string, Record<string, unknown>>;
    beforeEach(() => {
      stored = {};
      apiFetch.mockImplementation(async (_url: string, init?: RequestInit) => {
        if (init?.method !== 'POST') return json({ settings: stored[(init?.headers as Record<string, string>)['x-settings-username']] ?? null });
        const { username, settings } = JSON.parse(init.body as string);
        stored[username] = mergeStoredSettingStamps(stored[username] ?? null, settings);
        return json({ ok: true });
      });
    });
    afterEach(() => vi.unstubAllGlobals());
    /** A page opened now; its storage is the browser's, `kept` or a new one. */
    const open = async (kept?: Record<string, string>) => {
      localStorage.clear();
      for (const [key, value] of Object.entries(kept ?? {})) localStorage.setItem(key, value);
      return tab();
    };
    const tab = async () => {
      vi.resetModules();
      const { useSettingsStore: store } = await import('../settings-store');
      await import('../template-store');
      const signIn = async (login = A) => {
        store.getState().disableSync();
        await store.getState().loadFromServer(login.username, login.serverUrl);
        store.getState().enableSync(login.username, login.serverUrl);
        await store.getState().flushSync();
      };
      const choose = async (density: 'compact' | 'comfortable') => {
        store.getState().updateSetting('density', density);
        await store.getState().flushSync();
      };
      return { store, signIn, choose, close: () => { store.getState().disableSync(); return { ...localStorage } as Record<string, string>; } };
    };
    /** The usual browser, with a setting the server took and then lost. */
    const usualBrowser = async () => {
      const page = await open();
      await page.signIn();
      await page.choose('compact');
      const kept = page.close();
      stored = {};
      return kept;
    };

    it('sends no defaults from a new browser, however often it is opened', async () => {
      const usual = await usualBrowser();
      const fresh = await open();
      await fresh.signIn();
      const again = await open(fresh.close());
      await again.signIn();
      await again.signIn();
      expect(stored).toEqual({});
      again.close();
      const page = await open(usual);
      await page.signIn();
      expect(page.store.getState().density).toBe('compact');
      expect(stored[A.username].density).toBe('compact');
      page.close();
    });

    it("keeps the usual browser's choices when a new browser sends a change first", async () => {
      const usual = await usualBrowser();
      const fresh = await open();
      await fresh.signIn();
      fresh.store.getState().updateSetting('sendDelaySeconds', 30);
      await fresh.store.getState().flushSync();
      expect(stored[A.username]).toMatchObject({ sendDelaySeconds: 30 });
      fresh.close();
      const page = await open(usual);
      await page.signIn();
      expect(page.store.getState()).toMatchObject({ density: 'compact', sendDelaySeconds: 30 });
      expect(stored[A.username]).toMatchObject({ density: 'compact', sendDelaySeconds: 30 });
      expect(stored[A.username].explicitSettings).toEqual(expect.arrayContaining(['density', 'sendDelaySeconds']));
      page.close();
    });

    it('keeps a choice from before there were change times', async () => {
      const usual = await usualBrowser();
      delete usual['settings-sync-stamps'];
      const fresh = await open();
      await fresh.signIn();
      fresh.store.getState().updateSetting('sendDelaySeconds', 30);
      await fresh.store.getState().flushSync();
      fresh.close();
      const page = await open(usual);
      await page.signIn();
      expect(page.store.getState().density).toBe('compact');
      expect(stored[A.username].density).toBe('compact');
      page.close();
    });

    it("keeps the newer choice when an older browser's copy goes up first", async () => {
      const older = await usualBrowser();
      const newer = await open(older);
      await newer.signIn();
      await newer.choose('comfortable');
      const kept = newer.close();
      stored = {};
      const first = await open(older);
      await first.signIn();
      expect(stored[A.username].density).toBe('compact');
      first.close();
      const second = await open(kept);
      await second.signIn();
      expect(second.store.getState().density).toBe('comfortable');
      expect(stored[A.username].density).toBe('comfortable');
      second.close();
      const back = await open(older);
      await back.signIn();
      expect(back.store.getState().density).toBe('comfortable');
      back.close();
    });

    it('leaves the stamp of a choice nobody noted the time of', async () => {
      stored[A.username] = { density: 'compact', explicitSettings: ['density'], settingsModifiedAt: { density: 1 } };
      const page = await open();
      await page.signIn();
      await page.signIn();
      expect(page.store.getState().density).toBe('compact');
      expect(stored[A.username].settingsModifiedAt).toEqual({ density: 1 });
      page.close();
    });

    it("never takes over another account's settings from a window of the desktop app while sync is off", async () => {
      vi.stubGlobal('bulwarkDesktop', { version: 1, platform: 'win32', windows: {} });
      const page = await open();
      const stop = (await import('@/lib/desktop/window-sync')).startWindowSync();
      await page.signIn(B);
      page.store.getState().disableSync();
      // Another window, on A, writes A's settings.
      localStorage.setItem('settings-sync-owner', LOGIN_A);
      const written = JSON.stringify({ version: page.store.persist.getOptions().version, state: { density: 'compact', explicitSettings: ['density'] } });
      localStorage.setItem('settings-storage', written);
      window.dispatchEvent(new StorageEvent('storage', { key: 'settings-storage', newValue: written }));
      expect(page.store.getState().density).not.toBe('compact');
      localStorage.setItem('settings-sync-owner', LOGIN_B);
      await page.signIn(B);
      expect(stored[B.username]?.density).not.toBe('compact');
      stop();
      page.close();
    });

    it("never sends one account's settings as another's when two tabs switch", async () => {
      const one = await open();
      await one.signIn();
      await one.choose('compact');
      const two = await tab();
      await two.signIn();
      expect(two.store.getState().density).toBe('compact');
      await one.signIn(B);
      await two.signIn(B);
      expect(two.store.getState().density).not.toBe('compact');
      await two.signIn(B);
      two.store.getState().updateSetting('sendDelaySeconds', 30);
      await two.store.getState().flushSync();
      expect(stored[B.username].density).not.toBe('compact');
      expect(stored[A.username].density).toBe('compact');
      one.close();
      two.close();
    });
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
});
