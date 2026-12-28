import { beforeEach, describe, expect, it, vi } from 'vitest';

const apiFetch = vi.hoisted(() => vi.fn());

vi.mock('@/lib/browser-navigation', () => ({ apiFetch }));
vi.mock('@/lib/plugin-storage', async () => (await import('@/lib/__tests__/helpers/plugin-storage')).emptyPluginStorage());

import { useSettingsStore } from '../settings-store';
import { syncedThemePick, useThemeStore } from '../theme-store';
import { usePolicyStore } from '../policy-store';
import { NEVER_CHANGED } from '@/lib/settings-sync-stamps';
import { BUILTIN_THEMES } from '@/lib/builtin-themes';
import { DEFAULT_POLICY, DEFAULT_THEME_POLICY, type SignInTheme, type ThemePolicy } from '@/lib/admin/types';
import type { InstalledTheme } from '@/lib/plugin-types';

const theme = () => useThemeStore.getState();

function loadThemePolicy(patch: Partial<ThemePolicy>) {
  usePolicyStore.setState({
    policy: { ...DEFAULT_POLICY, themePolicy: { ...DEFAULT_THEME_POLICY, ...patch } },
    loaded: true,
  });
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

/** No theme picked and only the built-in ones installed, as on a new device. */
function resetThemeStore() {
  useThemeStore.setState({
    theme: 'system',
    themeChosen: false,
    activeThemeId: null,
    themeChoiceMade: false,
    awaitedThemeId: null,
    installedThemes: [...BUILTIN_THEMES],
    hydrated: false,
  });
  theme().initializeTheme();
}

describe('the picked theme and the settings sync', () => {
  // The picked theme lived in the browser only: whoever signed in next got the
  // theme of the person before, and the sign-in page showed it too.

  const A = { username: 'a@example.com', serverUrl: 'https://mail.example.com' };
  const B = { username: 'b@example.com', serverUrl: 'https://mail.example.com' };
  const ONYX = 'builtin-onyx';
  const QUI = 'builtin-qui';

  /** Server files by username; a missing entry means "no settings yet". */
  let serverFiles: Record<string, Record<string, unknown>> = {};
  /** Admin themes the server lists (GET /api/plugins). */
  let serverThemes: Array<Record<string, unknown>> = [];

  function posted(): Array<{ username: string; settings: Record<string, unknown> }> {
    return apiFetch.mock.calls
      .filter(([, init]) => (init as RequestInit | undefined)?.method === 'POST')
      .map(([, init]) => JSON.parse((init as RequestInit).body as string));
  }

  async function signIn(account: typeof A) {
    await useSettingsStore.getState().loadFromServer(account.username, account.serverUrl).finally(() => {
      useSettingsStore.getState().enableSync(account.username, account.serverUrl);
    });
  }

  async function signOut() {
    await useSettingsStore.getState().flushSync();
    useSettingsStore.getState().disableSync();
    useSettingsStore.getState().forgetSyncedSettings();
  }

  beforeEach(() => {
    localStorage.clear();
    serverFiles = {};
    serverThemes = [];
    apiFetch.mockReset();
    apiFetch.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url === '/api/plugins') return json({ plugins: [], themes: serverThemes });
      if (url.startsWith('/api/admin/themes/')) return new Response(':root { --color-primary: 1 2 3; } .dark { --color-primary: 1 2 3; }');
      if (init?.method === 'POST') {
        // The server keeps what it is sent.
        const body = JSON.parse(init.body as string);
        serverFiles[body.username] = body.settings;
        return json({ ok: true });
      }
      const username = (init?.headers as Record<string, string>)['x-settings-username'];
      return json({ settings: serverFiles[username] ?? null });
    });
    useSettingsStore.getState().disableSync();
    useSettingsStore.getState().resetToDefaults();
    usePolicyStore.setState({ policy: { ...DEFAULT_POLICY }, loaded: false });
    resetThemeStore();
    // The resets are the test's clean slate, not changes made on this device.
    localStorage.removeItem('settings-sync-stamps');
  });

  describe('the picked theme in the account\'s settings', () => {
    it('goes to the server with the settings', async () => {
      await signIn(A);
      theme().activateTheme(ONYX);
      await useSettingsStore.getState().flushSync();

      const sent = posted().at(-1)!;
      expect(sent.username).toBe(A.username);
      expect(sent.settings.activeThemeId).toBe(ONYX);
      expect(sent.settings.themeChoiceMade).toBe(true);
      expect((sent.settings.settingsModifiedAt as Record<string, number>).activeThemeId).toBeGreaterThan(0);
    });

    it('does not send the operator\'s default as the user\'s pick', async () => {
      await signIn(A);
      loadThemePolicy({ defaultThemeId: ONYX });
      expect(theme().activeThemeId).toBe(ONYX);
      useSettingsStore.getState().updateSetting('sendDelaySeconds', 10);
      await useSettingsStore.getState().flushSync();

      const sent = posted().at(-1)!;
      expect(sent.settings.activeThemeId).toBeNull();
      expect(sent.settings.themeChoiceMade).toBe(false);
      // As the first copy on this server, older than any pick.
      expect(sent.settings.settingsModifiedAt).toHaveProperty('activeThemeId', NEVER_CHANGED);
    });

    it('comes back in another browser', async () => {
      serverFiles[A.username] = { activeThemeId: ONYX, themeChoiceMade: true };
      await signIn(A);

      expect(theme().activeThemeId).toBe(ONYX);
      expect(theme().themeChoiceMade).toBe(true);
      // Taken from the account, not changed here: nothing to send.
      await useSettingsStore.getState().flushSync();
      expect(posted()).toEqual([]);
    });

    it('keeps Default when that is what the user picked', async () => {
      loadThemePolicy({ defaultThemeId: ONYX });
      serverFiles[A.username] = { activeThemeId: null, themeChoiceMade: true };
      await signIn(A);

      expect(theme().activeThemeId).toBeNull();
      expect(theme().themeChoiceMade).toBe(true);
    });

    it('leaves the sign-in page with the operator\'s theme after a sign-out', async () => {
      loadThemePolicy({ defaultThemeId: QUI });
      await signIn(A);
      theme().activateTheme(ONYX);
      await signOut();

      expect(theme().activeThemeId).toBe(QUI);
      expect(theme().themeChoiceMade).toBe(false);
      expect(serverFiles[A.username].activeThemeId).toBe(ONYX);
    });

    it('goes back to Default after a sign-out when the operator set no theme', async () => {
      await signIn(A);
      theme().activateTheme(ONYX);
      await signOut();

      expect(theme().activeThemeId).toBeNull();
      expect(theme().themeChoiceMade).toBe(false);
    });

    it('gives each account its own theme in one browser', async () => {
      serverFiles[B.username] = { activeThemeId: QUI, themeChoiceMade: true };
      await signIn(A);
      theme().activateTheme(ONYX);
      await signOut();

      await signIn(B);
      expect(theme().activeThemeId).toBe(QUI);
      await signOut();

      await signIn(A);
      expect(theme().activeThemeId).toBe(ONYX);
      expect(serverFiles[B.username].activeThemeId).toBe(QUI);
    });

    it('does not hand the theme to an account that never picked one', async () => {
      serverFiles[B.username] = { activeThemeId: null, themeChoiceMade: false };
      await signIn(A);
      theme().activateTheme(ONYX);
      useSettingsStore.getState().disableSync(); // e.g. the session expired

      await signIn(B);
      expect(theme().activeThemeId).toBeNull();
      expect(theme().themeChoiceMade).toBe(false);
    });

    it('keeps the theme when sync was never used', () => {
      theme().activateTheme(ONYX);
      useSettingsStore.getState().forgetSyncedSettings();
      expect(theme().activeThemeId).toBe(ONYX);
    });

    it('keeps a pick made here that the server never got', async () => {
      serverFiles[A.username] = { activeThemeId: QUI, themeChoiceMade: true, settingsModifiedAt: { activeThemeId: 1000, themeChoiceMade: 1000 } };
      await signIn(A);
      expect(theme().activeThemeId).toBe(QUI);

      // Picked, and the page reloaded before the push went out.
      theme().activateTheme(ONYX);
      useSettingsStore.getState().disableSync();
      await signIn(A);

      expect(theme().activeThemeId).toBe(ONYX);
      await useSettingsStore.getState().flushSync();
      expect(serverFiles[A.username].activeThemeId).toBe(ONYX);
    });
  });

  describe('a theme picked before the settings kept it', () => {
    it('goes up at the next load, so a sign-out does not lose it', async () => {
      theme().activateTheme(ONYX);
      localStorage.removeItem('settings-sync-stamps');
      serverFiles[A.username] = { fontSize: 'large' };

      await signIn(A);
      expect(theme().activeThemeId).toBe(ONYX);
      await signOut();
      expect(serverFiles[A.username].activeThemeId).toBe(ONYX);

      await signIn(A);
      expect(theme().activeThemeId).toBe(ONYX);
    });

    it('is left alone by a server copy without a pick', async () => {
      serverFiles[A.username] = { fontSize: 'large' };
      await signIn(A);
      theme().activateTheme(ONYX);
      useSettingsStore.getState().disableSync();
      localStorage.removeItem('settings-sync-stamps');
      serverFiles[A.username] = { fontSize: 'small' };

      await signIn(A);
      expect(theme().activeThemeId).toBe(ONYX);
    });
  });

  describe('a picked theme this browser does not have yet', () => {
    const CORP = { id: 'corp', name: 'Corp', version: '1.0.0', author: 'IT', description: '', variants: ['light', 'dark'], forceEnabled: false, hasSkin: false };

    it('applies once the admin theme is downloaded', async () => {
      serverFiles[A.username] = { activeThemeId: 'corp', themeChoiceMade: true };
      await signIn(A);
      expect(theme().activeThemeId).toBeNull();

      serverThemes = [CORP];
      await theme().syncServerThemes();

      expect(theme().activeThemeId).toBe('corp');
      expect(theme().themeChoiceMade).toBe(true);
      expect(theme().awaitedThemeId).toBeNull();
      // It was the account's pick all along, not a change made here.
      await useSettingsStore.getState().flushSync();
      expect(serverFiles[A.username].activeThemeId).toBe('corp');
      expect(serverFiles[A.username].settingsModifiedAt ?? {}).not.toHaveProperty('activeThemeId');
    });

    it('stays the account\'s pick while it is missing here', async () => {
      serverFiles[A.username] = { activeThemeId: 'made-at-home', themeChoiceMade: true };
      await signIn(A);
      await theme().syncServerThemes();
      expect(theme().activeThemeId).toBeNull();

      useSettingsStore.getState().updateSetting('sendDelaySeconds', 10);
      await useSettingsStore.getState().flushSync();
      expect(serverFiles[A.username].activeThemeId).toBe('made-at-home');
      expect(serverFiles[A.username].themeChoiceMade).toBe(true);
    });

    it('gives way to a theme picked here', async () => {
      serverFiles[A.username] = { activeThemeId: 'made-at-home', themeChoiceMade: true };
      await signIn(A);
      theme().activateTheme(ONYX);
      await useSettingsStore.getState().flushSync();

      expect(theme().awaitedThemeId).toBeNull();
      expect(serverFiles[A.username].activeThemeId).toBe(ONYX);
    });

    it('does not apply a theme the policy switched off', async () => {
      loadThemePolicy({ disabledBuiltinThemes: [ONYX] });
      serverFiles[A.username] = { activeThemeId: ONYX, themeChoiceMade: true };
      await signIn(A);

      expect(theme().activeThemeId).toBeNull();
    });
  });

  describe('a settings file', () => {
    it('carries the picked theme', async () => {
      theme().activateTheme(ONYX);
      const file = useSettingsStore.getState().exportSettings();
      theme().activateTheme(null);

      expect(useSettingsStore.getState().importSettings(file)).toBe(true);
      expect(theme().activeThemeId).toBe(ONYX);
    });
  });
});

describe('a built-in theme that moved to the directory', () => {
  const NORD: InstalledTheme = {
    id: 'nord', name: 'Nord', version: '1.0.0', author: 'Bulwark', description: '', css: ':root { --color-primary: #476489; }',
    variants: ['light', 'dark'], enabled: true, builtIn: false, managed: true,
  };

  beforeEach(() => {
    localStorage.clear();
    usePolicyStore.setState({ policy: { ...DEFAULT_POLICY }, loaded: false });
    resetThemeStore();
  });

  async function startWith(state: Record<string, unknown>, installed: InstalledTheme[] = []) {
    localStorage.setItem('theme-storage', JSON.stringify({
      version: 3,
      state: { theme: 'system', themeChosen: false, activeThemeId: 'builtin-nord', themeChoiceMade: true, awaitedThemeId: null, installedThemes: installed, customTokens: {}, ...state },
    }));
    await useThemeStore.persist.rehydrate();
  }

  it('waits for its package, still as the pick of the account, with its own colours kept', async () => {
    await startWith({ customTokens: { 'builtin-nord': { light: { primary: '#112233' } } } });
    expect(theme().activeThemeId).toBeNull();
    expect(syncedThemePick()).toEqual({ activeThemeId: 'nord', themeChoiceMade: true });
    expect(theme().customTokens).toEqual({ nord: { light: { primary: '#112233' } } });
  });

  it('is on at once where the package is installed', async () => {
    await startWith({}, [NORD]);
    expect(theme().activeThemeId).toBe('nord');
  });

  it('waits for nothing when it was only the operator\'s default', async () => {
    await startWith({ themeChoiceMade: false });
    expect(theme().awaitedThemeId).toBeNull();
  });

  it('comes back when its package is installed later, also after a reload', async () => {
    await startWith({});
    await useThemeStore.persist.rehydrate();
    expect(theme().awaitedThemeId).toBe('nord');
    apiFetch.mockImplementation(async (url: string) => (url === '/api/plugins'
      ? json({ plugins: [], themes: [{ id: 'nord', name: 'Nord', version: '1.0.0', author: 'Bulwark', variants: ['light', 'dark'], hasSkin: false }] })
      : new Response(NORD.css)));
    await theme().syncServerThemes();
    expect(theme().activeThemeId).toBe('nord');
    expect(theme().awaitedThemeId).toBeNull();
  });

  it('stays away once Default was picked instead', async () => {
    await startWith({});
    theme().activateTheme(null);
    expect(syncedThemePick()).toEqual({ activeThemeId: null, themeChoiceMade: true });
  });

  it('is found under its new id when the account\'s settings name the old one', () => {
    useThemeStore.setState({ installedThemes: [...BUILTIN_THEMES, NORD] });
    theme().applySyncedThemePick({ activeThemeId: 'builtin-nord', themeChoiceMade: true });
    expect(theme().activeThemeId).toBe('nord');
  });
});

describe('the default theme in the policy', () => {
  // #689: the policy loads after the theme store has started, so its default
  // theme never reached a user who had not picked one.

  const ONYX = 'builtin-onyx';

  beforeEach(() => {
    localStorage.clear();
    useSettingsStore.getState().disableSync();
    apiFetch.mockReset();
    usePolicyStore.setState({ policy: { ...DEFAULT_POLICY }, loaded: false });
    resetThemeStore();
  });

  describe('default theme policy (#689)', () => {
    it('applies the default when the policy loads after start-up', () => {
      loadThemePolicy({ defaultThemeId: ONYX });
      expect(theme().activeThemeId).toBe(ONYX);
      expect(theme().themeChoiceMade).toBe(false);
    });

    it('is not in use before it is installed', () => {
      loadThemePolicy({ defaultThemeId: 'nord' });
      theme().initializeTheme();
      expect(theme().activeThemeId).toBeNull();
    });

    it('keeps Default when the user picked it', () => {
      theme().activateTheme(null);
      loadThemePolicy({ defaultThemeId: ONYX });
      expect(theme().activeThemeId).toBeNull();
    });

    it('keeps a theme the user picked', () => {
      theme().activateTheme('builtin-qui');
      loadThemePolicy({ defaultThemeId: ONYX });
      expect(theme().activeThemeId).toBe('builtin-qui');
    });

    it('follows the operator changing a default the user never touched', () => {
      loadThemePolicy({ defaultThemeId: ONYX });
      loadThemePolicy({ defaultThemeId: 'builtin-qui' });
      expect(theme().activeThemeId).toBe('builtin-qui');
    });

    it('does not count a switch made for the admin as the user\'s pick', () => {
      theme().activateTheme(null, { chosen: false });
      loadThemePolicy({ defaultThemeId: ONYX });
      expect(theme().activeThemeId).toBe(ONYX);
    });

    it('applies an admin theme as default once the server themes are installed', async () => {
      loadThemePolicy({ defaultThemeId: 'corp' });
      expect(theme().activeThemeId).toBeNull();

      apiFetch.mockImplementation(async (url: string) => {
        if (url === '/api/plugins') {
          return json({
            plugins: [],
            themes: [{ id: 'corp', name: 'Corp', version: '1.0.0', author: 'IT', variants: ['light', 'dark'], hasSkin: false }],
          });
        }
        if (url.startsWith('/api/admin/themes/corp/css')) {
          return new Response(':root { --color-primary: 1 2 3; } .dark { --color-primary: 1 2 3; }');
        }
        return json(null, 404);
      });
      await theme().syncServerThemes();

      expect(theme().installedThemes.some((t) => t.id === 'corp')).toBe(true);
      expect(theme().activeThemeId).toBe('corp');
    });
  });

  describe('theme settings stored before #689', () => {
    it.each([
      [ONYX, true],
      [null, false],
    ])('takes a stored theme %s as chosen: %s', async (stored, chosen) => {
      localStorage.setItem('theme-storage', JSON.stringify({
        state: { theme: 'system', themeChosen: false, activeThemeId: stored, installedThemes: [] },
        version: 1,
      }));
      await useThemeStore.persist.rehydrate();
      expect(theme().themeChoiceMade).toBe(chosen);
    });
  });
});

describe('the theme on the sign-in page', () => {
  // #1846: the admin's default or forced theme reached a browser only with the
  // theme list after signing in, so the sign-in page of a browser that never
  // signed in had the stock colours.

  const CSS = ':root { --color-primary: 46 19 70; } .dark { --color-primary: 46 19 70; }';

  const CORP: SignInTheme = {
    id: 'corp', name: 'Corp', version: '1.0.0', author: 'IT', description: '',
    variants: ['light', 'dark'], forceEnabled: false, hasSkin: false, contentHash: 'abc',
  };

  /** The policy as the server answers a visitor who is not signed in. */
  function loadVisitorPolicy(signInTheme: SignInTheme | null, themePolicy: Partial<ThemePolicy> = {}) {
    usePolicyStore.setState({
      policy: { ...DEFAULT_POLICY, themePolicy: { ...DEFAULT_THEME_POLICY, ...themePolicy }, signInTheme },
      loaded: true,
    });
  }

  beforeEach(() => {
    localStorage.clear();
    useSettingsStore.getState().disableSync();
    apiFetch.mockReset();
    apiFetch.mockImplementation(async (url: string) => {
      // Before signing in the theme list is refused; the CSS is served to anyone.
      if (url === '/api/plugins') return json({ error: 'Not authenticated' }, 401);
      if (url.startsWith('/api/admin/themes/corp/css')) return new Response(CSS);
      return json(null, 404);
    });
    usePolicyStore.setState({ policy: { ...DEFAULT_POLICY }, loaded: false });
    resetThemeStore();
  });

  const settle = () => vi.waitFor(() => expect(apiFetch).toHaveBeenCalled());

  describe('the admin theme on the sign-in page (#1846)', () => {
    it('installs and applies the default theme in a browser that never signed in', async () => {
      loadVisitorPolicy(CORP, { defaultThemeId: 'corp' });
      await vi.waitFor(() => expect(theme().activeThemeId).toBe('corp'));
      expect(apiFetch).toHaveBeenCalledWith('/api/admin/themes/corp/css?v=abc');
      expect(theme().installedThemes.find((t) => t.id === 'corp')).toMatchObject({ managed: true, css: expect.stringContaining('46 19 70') });
      expect(theme().themeChoiceMade).toBe(false);
    });

    it('applies the theme when the policy arrived before this store was loaded (#2326)', async () => {
      vi.resetModules();
      const { usePolicyStore: earlyPolicy } = await import('../policy-store');
      earlyPolicy.setState({
        policy: {
          ...DEFAULT_POLICY,
          themePolicy: { ...DEFAULT_THEME_POLICY, defaultThemeId: 'corp', defaultColorMode: 'dark' },
          signInTheme: CORP,
        },
        loaded: true,
      });
      const { useThemeStore: lateTheme } = await import('../theme-store');

      await vi.waitFor(() => expect(lateTheme.getState().activeThemeId).toBe('corp'));
      expect(apiFetch).toHaveBeenCalledWith('/api/admin/themes/corp/css?v=abc');
      expect(lateTheme.getState().theme).toBe('dark');
    });

    it('applies the theme switched on for everyone over a theme the visitor picked', async () => {
      theme().activateTheme('builtin-onyx');
      loadVisitorPolicy({ ...CORP, forceEnabled: true });
      await vi.waitFor(() => expect(theme().activeThemeId).toBe('corp'));
    });

    it('keeps a theme the visitor picked when the admin theme is only the default', async () => {
      theme().activateTheme('builtin-onyx');
      loadVisitorPolicy(CORP, { defaultThemeId: 'corp' });
      await settle();
      await vi.waitFor(() => expect(theme().installedThemes.some((t) => t.id === 'corp')).toBe(true));
      expect(theme().activeThemeId).toBe('builtin-onyx');
    });

    it('stops forcing a theme the server no longer forces, and removes nothing', async () => {
      const old: InstalledTheme = {
        id: 'old', name: 'Old', version: '1.0.0', author: 'IT', description: '', css: CSS,
        variants: ['light', 'dark'], enabled: true, builtIn: false, managed: true, forceEnabled: true,
      };
      useThemeStore.setState({ installedThemes: [...BUILTIN_THEMES, old] });
      loadVisitorPolicy(null);
      await vi.waitFor(() => expect(theme().installedThemes.find((t) => t.id === 'old')?.forceEnabled).toBe(false));
      expect(theme().installedThemes.some((t) => t.id === 'old')).toBe(true);
    });

    it('does nothing with a policy that has no sign-in theme field (signed in)', async () => {
      usePolicyStore.setState({
        policy: { ...DEFAULT_POLICY, themePolicy: { ...DEFAULT_THEME_POLICY, defaultThemeId: 'corp' } },
        loaded: true,
      });
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(apiFetch).not.toHaveBeenCalled();
      expect(theme().activeThemeId).toBeNull();
    });
  });
});
