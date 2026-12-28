import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const apiFetch = vi.hoisted(() => vi.fn());

vi.mock('@/lib/browser-navigation', () => ({ apiFetch }));

import { useSettingsStore } from '../settings-store';
import '../template-store';
import { mergeStoredSettingStamps } from '@/lib/settings-sync-stamps';

const A = { username: 'a@example.com', serverUrl: 'https://mail.example.com' };
const LOGIN_A = 'a@example.com@mail.example.com';
const LOGIN_B = 'b@example.com@mail.example.com';

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

/** The settings of the last push. */
const lastPush = () => {
  const push = apiFetch.mock.calls.map((call) => call[1] as RequestInit | undefined).filter((init) => init?.method === 'POST').at(-1);
  return push ? JSON.parse(push.body as string).settings as Record<string, unknown> : undefined;
};

beforeEach(() => {
  localStorage.clear();
  apiFetch.mockReset();
  apiFetch.mockImplementation(async (_url: string, init?: RequestInit) => json(init?.method === 'POST' ? { ok: true } : { settings: null }));
  useSettingsStore.getState().disableSync();
  useSettingsStore.setState({ density: 'regular', settingsSyncDisabled: false, explicitSettings: [] });
  localStorage.clear();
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
    const { useTemplateStore: templates } = await import('../template-store');
    const { useThemeStore: theme } = await import('../theme-store');
    const { useLocaleStore: locale } = await import('../locale-store');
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
    return { store, templates, theme, locale, signIn, choose, close: () => { store.getState().disableSync(); return { ...localStorage } as Record<string, string>; } };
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

  it("starts afresh after a tab with another account wrote its settings into the storage", async () => {
    const one = await open();
    await one.signIn();
    await one.choose('compact');
    const two = await tab();
    await two.signIn(B);
    two.store.getState().updateSetting('sendDelaySeconds', 30);
    await two.store.getState().flushSync();
    // The first tab, still on A, writes all it shows; then B's tab is opened again.
    await one.choose('comfortable');
    stored = {};
    one.store.getState().disableSync();
    two.store.getState().disableSync();
    const again = await tab();
    await again.signIn(B);
    expect(again.store.getState().density).toBe('regular');
    expect(stored).toEqual({});
    again.close();
  });

  it("keeps the theme and language another account's tab picks out of this account's copy", async () => {
    const theirs = { theme: 'light', themeChosen: true, locale: 'en', settingsModifiedAt: { theme: 1000, themeChosen: 1000, locale: 1000 } };
    stored[B.username] = { ...theirs };
    const one = await open();
    await one.signIn();
    const two = await tab();
    await two.signIn(B);
    one.theme.getState().setTheme('dark');
    one.locale.getState().setLocale('de');
    await one.store.getState().flushSync();
    const again = await tab();
    await again.signIn(B);
    expect(stored[B.username]).toMatchObject(theirs);
    expect(again.theme.getState().theme).toBe('light');
    delete stored[B.username];
    one.theme.getState().setTheme('system');
    one.theme.getState().setTheme('dark');
    await one.store.getState().flushSync();
    const third = await tab();
    await third.signIn(B);
    expect(stored[B.username]).toBeUndefined();
    for (const page of [one, two, again, third]) page.store.getState().disableSync();
  });

  it("doesn't take over the templates another account's tab writes", async () => {
    const one = await open();
    await one.signIn();
    const two = await tab();
    await two.signIn(B);
    one.templates.getState().addTemplate({ name: 'For A', subject: 'A', body: 'A', category: '', isFavorite: false });
    window.dispatchEvent(new StorageEvent('storage', { key: 'template-storage', newValue: localStorage.getItem('template-storage'), storageArea: window.localStorage }));
    await new Promise((resolve) => setTimeout(resolve, 0));
    two.store.getState().updateSetting('sendDelaySeconds', 30);
    await two.store.getState().flushSync();
    expect(two.templates.getState().templates).toEqual([]);
    expect(stored[B.username].templates).toEqual([]);
    one.store.getState().disableSync();
    two.store.getState().disableSync();
  });

  it("doesn't show one window the settings another one loads for its account", async () => {
    vi.stubGlobal('bulwarkDesktop', { version: 1, platform: 'win32', windows: {} });
    stored[A.username] = { density: 'compact', explicitSettings: ['density'], settingsModifiedAt: { density: 1000 } };
    stored[B.username] = { density: 'comfortable', sendDelaySeconds: 30, explicitSettings: ['density', 'sendDelaySeconds'], settingsModifiedAt: { density: 2000, sendDelaySeconds: 2000 } };
    const one = await open();
    const stop = (await import('@/lib/desktop/window-sync')).startWindowSync();
    await one.signIn();
    const two = await tab();
    const write = Storage.prototype.setItem;
    const spy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key: string, value: string) {
      write.call(this, key, value);
      if (key === 'settings-storage') window.dispatchEvent(new StorageEvent('storage', { key, newValue: value, storageArea: window.localStorage }));
    });
    try {
      await two.signIn(B);
    } finally {
      spy.mockRestore();
    }
    await new Promise((resolve) => setTimeout(resolve, 0));
    await one.store.getState().flushSync();
    expect(one.store.getState().density).toBe('compact');
    expect(one.store.getState().sendDelaySeconds).not.toBe(30);
    expect(stored[A.username]).not.toMatchObject({ sendDelaySeconds: 30 });
    stop();
    one.store.getState().disableSync();
    two.store.getState().disableSync();
  });

  it("doesn't put the time of another account's change on a value of this one", async () => {
    const now = Date.now();
    stored[B.username] = { density: 'comfortable', explicitSettings: ['density'], settingsModifiedAt: { density: now - 60_000 } };
    const one = await open();
    await one.signIn();
    const two = await tab();
    await two.signIn(B);
    // B's phone changes it, then A's tab the same setting of its own.
    stored[B.username] = { density: 'compact', explicitSettings: ['density'], settingsModifiedAt: { density: now - 10_000 } };
    one.store.getState().updateSetting('density', 'comfortable');
    await one.store.getState().flushSync();
    two.store.getState().updateSetting('sendDelaySeconds', 30);
    await two.store.getState().flushSync();
    expect(stored[B.username]).toMatchObject({ density: 'compact', sendDelaySeconds: 30 });
    one.store.getState().disableSync();
    two.store.getState().disableSync();
  });

  it("writes its own settings again when another account's tab wrote between the load and the start of sync", async () => {
    const one = await open();
    await one.signIn();
    const two = await tab();
    await two.store.getState().loadFromServer(B.username, B.serverUrl);
    await one.choose('compact');
    two.store.getState().enableSync(B.username, B.serverUrl);
    const again = await tab();
    await again.signIn(B);
    expect(again.store.getState().density).toBe('regular');
    expect(stored[B.username]).toBeUndefined();
    for (const page of [one, two, again]) page.store.getState().disableSync();
  });

  it("leaves the theme and language in the browser alone when a tab writes its settings over another account's", async () => {
    const one = await open();
    await one.signIn();
    one.theme.getState().setTheme('dark');
    const two = await tab();
    await two.signIn(B);
    two.theme.getState().setTheme('light');
    two.locale.getState().setLocale('fr');
    const kept = [localStorage.getItem('theme-storage'), localStorage.getItem('locale-storage')];
    one.store.getState().updateSetting('density', 'compact');
    expect(localStorage.getItem('settings-sync-owner')).toBe(LOGIN_A);
    expect([localStorage.getItem('theme-storage'), localStorage.getItem('locale-storage')]).toEqual(kept);
    one.store.getState().disableSync();
    two.store.getState().disableSync();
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
