import { beforeEach, describe, expect, it, vi } from 'vitest';

const validator = vi.hoisted(() => ({ result: null as unknown }));
vi.mock('@/lib/plugin-validator', () => ({ extractTheme: vi.fn(async () => validator.result) }));
vi.mock('@/lib/plugin-storage', async () => (await import('@/lib/__tests__/helpers/plugin-storage')).emptyPluginStorage());

import { useThemeStore } from '@/stores/theme-store';
import { usePolicyStore } from '@/stores/policy-store';
import { pluginStorage } from '@/lib/plugin-storage';
import type { InstalledTheme } from '@/lib/plugin-types';

const MANIFEST = { id: 'sea', name: 'Sea', version: '1.0.0', author: 'A', description: 'Blue', variants: ['light', 'dark'] };

function pkg(over: { version?: string; skin?: string | null; preview?: string | null } = {}) {
  validator.result = {
    valid: true,
    errors: [],
    warnings: ['from the package'],
    manifest: { ...MANIFEST, version: over.version ?? MANIFEST.version },
    css: ':root{--color-primary:#036}',
    skin: over.skin === undefined ? '.x{color:red}' : over.skin,
    preview: over.preview === undefined ? 'data:image/png;base64,AA==' : over.preview,
  };
  return new File(['zip'], 'sea.zip');
}

const OTHER: InstalledTheme = {
  id: 'other', name: 'Other', version: '1.0.0', author: 'B', description: '',
  css: ':root{}', variants: ['light'], enabled: true, builtIn: false,
};

function customThemes(): InstalledTheme[] {
  return useThemeStore.getState().installedThemes.filter((t) => !t.builtIn);
}

beforeEach(() => {
  vi.clearAllMocks();
  const builtIns = useThemeStore.getState().installedThemes.filter((t) => t.builtIn);
  useThemeStore.setState({ installedThemes: [...builtIns, OTHER], activeThemeId: null, customTokens: {} });
});

describe('installing a theme package', () => {
  it('adds a new theme with its stylesheet, skin and preview', async () => {
    const result = await useThemeStore.getState().installTheme(pkg());

    expect(result.success).toBe(true);
    expect(result.warnings).toContain('from the package');
    expect(customThemes().map((t) => t.id)).toEqual(['other', 'sea']);
    expect(customThemes()[1]).toMatchObject({ id: 'sea', version: '1.0.0', enabled: true, builtIn: false, skin: '.x{color:red}', preview: 'data:image/png;base64,AA==' });
    expect(pluginStorage.saveThemeCSS).toHaveBeenCalledWith('sea', expect.any(String));
    expect(pluginStorage.saveThemeSkin).toHaveBeenCalledWith('sea', '.x{color:red}');
    expect(pluginStorage.savePreview).toHaveBeenCalledWith('sea', 'data:image/png;base64,AA==');
    expect(pluginStorage.deleteThemeSkin).not.toHaveBeenCalled();
  });

  it('replaces an installed theme of the same id in place, and drops a skin the new version lacks', async () => {
    await useThemeStore.getState().installTheme(pkg());
    useThemeStore.setState((s) => ({ installedThemes: [...s.installedThemes, { ...OTHER, id: 'last' }] }));
    vi.clearAllMocks();

    const result = await useThemeStore.getState().installTheme(pkg({ version: '2.0.0', skin: null, preview: null }));

    expect(result.success).toBe(true);
    expect(customThemes().map((t) => t.id)).toEqual(['other', 'sea', 'last']);
    expect(customThemes()[1]).toMatchObject({ version: '2.0.0', skin: undefined, preview: undefined });
    expect(pluginStorage.deleteThemeSkin).toHaveBeenCalledWith('sea');
    expect(pluginStorage.saveThemeSkin).not.toHaveBeenCalled();
    expect(pluginStorage.savePreview).not.toHaveBeenCalled();
  });

  it('refuses a package that is not valid', async () => {
    validator.result = { valid: false, errors: ['no manifest'], warnings: [] };
    const result = await useThemeStore.getState().installTheme(new File(['x'], 'x.zip'));
    expect(result).toEqual({ success: false, error: 'no manifest', warnings: [] });
    expect(customThemes().map((t) => t.id)).toEqual(['other']);
  });
});

describe('a theme whose stylesheet is read from storage after a reload', () => {
  const stored = (over: Partial<InstalledTheme> = {}): InstalledTheme => ({ ...OTHER, css: '', apiVersion: 2, variants: ['light', 'dark'], ...over });
  const pageCSS = () => document.getElementById('active-theme')?.textContent ?? '';
  const start = (theme: InstalledTheme, mode: 'light' | 'dark') => {
    vi.mocked(pluginStorage.getThemeCSS).mockResolvedValueOnce(':root{--stored:1}');
    useThemeStore.setState((s) => ({ installedThemes: [...s.installedThemes.filter((t) => t.builtIn), theme], activeThemeId: theme.id, themeChoiceMade: true, theme: mode }));
  };

  it('is left out in a mode it has nothing for', async () => {
    start(stored({ variants: ['light'] }), 'dark');
    useThemeStore.getState().initializeTheme();
    await vi.waitFor(() => expect(customThemes()[0].css).not.toBe(''));
    expect(pageCSS()).not.toContain('--stored');
  });

  it('stays off when Default was picked right after it', async () => {
    start(stored(), 'light');
    useThemeStore.getState().activateTheme('other');
    useThemeStore.getState().activateTheme(null);
    await vi.waitFor(() => expect(customThemes()[0].css).not.toBe(''));
    expect(useThemeStore.getState().activeThemeId).toBeNull();
    expect(pageCSS()).not.toContain('--stored');
  });

  it('leaves a late light-only skin off the page after switching to dark', async () => {
    const skin = Promise.withResolvers<string>();
    vi.mocked(pluginStorage.getThemeSkin).mockReturnValueOnce(skin.promise);
    const theme = stored({ css: ':root { --color-primary: #124578; }', variants: ['light'] });
    useThemeStore.setState((s) => ({ installedThemes: [...s.installedThemes.filter((t) => t.builtIn), theme], resolvedTheme: 'light' }));
    useThemeStore.getState().activateTheme(theme.id);
    useThemeStore.getState().setTheme('dark');
    skin.resolve('.toolbar { color: red; }');
    await skin.promise;
    expect(document.getElementById('active-theme-skin')).toBeNull();
  });

  it('comes with its skin', async () => {
    vi.mocked(pluginStorage.getThemeSkin).mockResolvedValueOnce('.x{color:red}');
    start(stored(), 'light');
    useThemeStore.getState().initializeTheme();
    await vi.waitFor(() => expect(customThemes()[0].skin).toBe('.x{color:red}'));
    expect(pageCSS()).toContain('--stored');
  });
});

describe('uninstalling a theme', () => {
  it('restores the saved default colours when the active theme goes away', () => {
    useThemeStore.setState({ activeThemeId: 'other' });
    useThemeStore.getState().setCustomToken(null, 'light', 'primary', '#00796b');
    useThemeStore.getState().uninstallTheme('other');
    expect(document.getElementById('active-theme')?.textContent).toContain('--color-primary: #00796b');
  });

  it('takes the active theme off the page, out of storage and out of the list', () => {
    useThemeStore.setState({ activeThemeId: 'other' });
    useThemeStore.getState().uninstallTheme('other');

    expect(customThemes()).toEqual([]);
    expect(useThemeStore.getState().activeThemeId).toBeNull();
    expect(pluginStorage.deleteThemeCSS).toHaveBeenCalledWith('other');
    expect(pluginStorage.deleteThemeSkin).toHaveBeenCalledWith('other');
    expect(pluginStorage.deletePreview).toHaveBeenCalledWith('other');
  });

  it('leaves another theme active', () => {
    useThemeStore.setState((s) => ({ installedThemes: [...s.installedThemes, { ...OTHER, id: 'kept' }], activeThemeId: 'kept' }));
    useThemeStore.getState().uninstallTheme('other');
    expect(customThemes().map((t) => t.id)).toEqual(['kept']);
    expect(useThemeStore.getState().activeThemeId).toBe('kept');
  });

  it('keeps a theme that is forced on, by its flag or by policy', () => {
    useThemeStore.setState((s) => ({ installedThemes: [...s.installedThemes, { ...OTHER, id: 'forced', forceEnabled: true }] }));
    useThemeStore.getState().uninstallTheme('forced');
    vi.spyOn(usePolicyStore.getState(), 'isThemeForceEnabled').mockImplementation((id: string) => id === 'other');
    useThemeStore.getState().uninstallTheme('other');
    expect(customThemes().map((t) => t.id)).toEqual(['other', 'forced']);
    expect(pluginStorage.deleteThemeCSS).not.toHaveBeenCalled();
  });
});
