import { beforeEach, describe, expect, it, vi } from 'vitest';

const apiFetch = vi.hoisted(() => vi.fn());

vi.mock('@/lib/browser-navigation', () => ({ apiFetch }));
vi.mock('@/lib/plugin-storage', () => ({
  pluginStorage: {
    saveThemeCSS: vi.fn(async () => {}),
    getThemeCSS: vi.fn(async () => null),
    deleteThemeCSS: vi.fn(async () => {}),
    deleteThemeSkin: vi.fn(async () => {}),
    deletePreview: vi.fn(async () => {}),
    getThemeSkin: vi.fn(async () => null),
    saveThemeSkin: vi.fn(async () => {}),
  },
}));

import { useSettingsStore } from '../settings-store';
import { useThemeStore } from '../theme-store';
import { usePolicyStore } from '../policy-store';
import { BUILTIN_THEMES } from '@/lib/builtin-themes';
import { DEFAULT_POLICY, DEFAULT_THEME_POLICY, type ThemePolicy } from '@/lib/admin/types';

// The picked theme lived in the browser only: whoever signed in next got the
// theme of the person before, and the sign-in page showed it too.

const A = { username: 'a@example.com', serverUrl: 'https://mail.example.com' };
const B = { username: 'b@example.com', serverUrl: 'https://mail.example.com' };
const NORD = 'builtin-nord';
const QUI = 'builtin-qui';

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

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

function loadThemePolicy(patch: Partial<ThemePolicy>) {
  usePolicyStore.setState({
    policy: { ...DEFAULT_POLICY, themePolicy: { ...DEFAULT_THEME_POLICY, ...patch } },
    loaded: true,
  });
}

const theme = () => useThemeStore.getState();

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
  // The resets are the test's clean slate, not changes made on this device.
  localStorage.removeItem('settings-sync-stamps');
});

describe('the picked theme in the account\'s settings', () => {
  it('goes to the server with the settings', async () => {
    await signIn(A);
    theme().activateTheme(NORD);
    await useSettingsStore.getState().flushSync();

    const sent = posted().at(-1)!;
    expect(sent.username).toBe(A.username);
    expect(sent.settings.activeThemeId).toBe(NORD);
    expect(sent.settings.themeChoiceMade).toBe(true);
    expect((sent.settings.settingsModifiedAt as Record<string, number>).activeThemeId).toBeGreaterThan(0);
  });

  it('does not send the operator\'s default as the user\'s pick', async () => {
    await signIn(A);
    loadThemePolicy({ defaultThemeId: NORD });
    expect(theme().activeThemeId).toBe(NORD);
    useSettingsStore.getState().updateSetting('sendDelaySeconds', 10);
    await useSettingsStore.getState().flushSync();

    const sent = posted().at(-1)!;
    expect(sent.settings.activeThemeId).toBeNull();
    expect(sent.settings.themeChoiceMade).toBe(false);
    expect(sent.settings.settingsModifiedAt).not.toHaveProperty('activeThemeId');
  });

  it('comes back in another browser', async () => {
    serverFiles[A.username] = { activeThemeId: NORD, themeChoiceMade: true };
    await signIn(A);

    expect(theme().activeThemeId).toBe(NORD);
    expect(theme().themeChoiceMade).toBe(true);
    // Taken from the account, not changed here: nothing to send.
    await useSettingsStore.getState().flushSync();
    expect(posted()).toEqual([]);
  });

  it('keeps Default when that is what the user picked', async () => {
    loadThemePolicy({ defaultThemeId: NORD });
    serverFiles[A.username] = { activeThemeId: null, themeChoiceMade: true };
    await signIn(A);

    expect(theme().activeThemeId).toBeNull();
    expect(theme().themeChoiceMade).toBe(true);
  });

  it('leaves the sign-in page with the operator\'s theme after a sign-out', async () => {
    loadThemePolicy({ defaultThemeId: QUI });
    await signIn(A);
    theme().activateTheme(NORD);
    await signOut();

    expect(theme().activeThemeId).toBe(QUI);
    expect(theme().themeChoiceMade).toBe(false);
    expect(serverFiles[A.username].activeThemeId).toBe(NORD);
  });

  it('goes back to Default after a sign-out when the operator set no theme', async () => {
    await signIn(A);
    theme().activateTheme(NORD);
    await signOut();

    expect(theme().activeThemeId).toBeNull();
    expect(theme().themeChoiceMade).toBe(false);
  });

  it('gives each account its own theme in one browser', async () => {
    serverFiles[B.username] = { activeThemeId: QUI, themeChoiceMade: true };
    await signIn(A);
    theme().activateTheme(NORD);
    await signOut();

    await signIn(B);
    expect(theme().activeThemeId).toBe(QUI);
    await signOut();

    await signIn(A);
    expect(theme().activeThemeId).toBe(NORD);
    expect(serverFiles[B.username].activeThemeId).toBe(QUI);
  });

  it('does not hand the theme to an account that never picked one', async () => {
    serverFiles[B.username] = { activeThemeId: null, themeChoiceMade: false };
    await signIn(A);
    theme().activateTheme(NORD);
    useSettingsStore.getState().disableSync(); // e.g. the session expired

    await signIn(B);
    expect(theme().activeThemeId).toBeNull();
    expect(theme().themeChoiceMade).toBe(false);
  });

  it('keeps the theme when sync was never used', () => {
    theme().activateTheme(NORD);
    useSettingsStore.getState().forgetSyncedSettings();
    expect(theme().activeThemeId).toBe(NORD);
  });

  it('keeps a pick made here that the server never got', async () => {
    serverFiles[A.username] = { activeThemeId: QUI, themeChoiceMade: true, settingsModifiedAt: { activeThemeId: 1000, themeChoiceMade: 1000 } };
    await signIn(A);
    expect(theme().activeThemeId).toBe(QUI);

    // Picked, and the page reloaded before the push went out.
    theme().activateTheme(NORD);
    useSettingsStore.getState().disableSync();
    await signIn(A);

    expect(theme().activeThemeId).toBe(NORD);
    await useSettingsStore.getState().flushSync();
    expect(serverFiles[A.username].activeThemeId).toBe(NORD);
  });
});

describe('a theme picked before the settings kept it', () => {
  it('goes up at the next load, so a sign-out does not lose it', async () => {
    theme().activateTheme(NORD);
    localStorage.removeItem('settings-sync-stamps');
    serverFiles[A.username] = { fontSize: 'large' };

    await signIn(A);
    expect(theme().activeThemeId).toBe(NORD);
    await signOut();
    expect(serverFiles[A.username].activeThemeId).toBe(NORD);

    await signIn(A);
    expect(theme().activeThemeId).toBe(NORD);
  });

  it('is left alone by a server copy without a pick', async () => {
    serverFiles[A.username] = { fontSize: 'large' };
    await signIn(A);
    theme().activateTheme(NORD);
    useSettingsStore.getState().disableSync();
    localStorage.removeItem('settings-sync-stamps');
    serverFiles[A.username] = { fontSize: 'small' };

    await signIn(A);
    expect(theme().activeThemeId).toBe(NORD);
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
    theme().activateTheme(NORD);
    await useSettingsStore.getState().flushSync();

    expect(theme().awaitedThemeId).toBeNull();
    expect(serverFiles[A.username].activeThemeId).toBe(NORD);
  });

  it('does not apply a theme the policy switched off', async () => {
    loadThemePolicy({ disabledBuiltinThemes: [NORD] });
    serverFiles[A.username] = { activeThemeId: NORD, themeChoiceMade: true };
    await signIn(A);

    expect(theme().activeThemeId).toBeNull();
  });
});

describe('a settings file', () => {
  it('carries the picked theme', async () => {
    theme().activateTheme(NORD);
    const file = useSettingsStore.getState().exportSettings();
    theme().activateTheme(null);

    expect(useSettingsStore.getState().importSettings(file)).toBe(true);
    expect(theme().activeThemeId).toBe(NORD);
  });
});
