import { beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('@/lib/plugin-storage', () => ({ pluginStorage: { deleteThemeCSS: vi.fn(async () => {}), deleteThemeSkin: vi.fn(async () => {}), deletePreview: vi.fn(async () => {}), getThemeSkin: vi.fn(async () => null) } }));

import { bootConfig, bootSkeletonScript } from '@/lib/boot-skeleton/boot-script';
import { DEFAULT_POLICY, type SettingsPolicy } from '@/lib/admin/types';
import type { InstalledTheme } from '@/lib/plugin-types';
import { LAYOUT_SETTING_KEYS, readThemeLayout, themeParts, type ThemeLayout } from '@/lib/theme-layout';
import { usePolicyStore } from '../policy-store';
import { useSettingsStore } from '../settings-store';
import { useThemeStore } from '../theme-store';

// A theme's layout block is a layer over the settings: in force while it is on, never written.

const LAYOUT: ThemeLayout = { proInterface: true, mailLayout: 'horizontal', density: 'compact', statusBar: true, keySet: 'thunderbird' };
const theme = (id: string, layout?: ThemeLayout) => ({ id, name: id, version: '1.0.0', author: 'a', description: '', css: ':root{}', variants: ['light', 'dark'], enabled: true, builtIn: false, layout }) as InstalledTheme;
const builtIn = useThemeStore.getInitialState().installedThemes;
const settings = () => useSettingsStore.getState();
const activate = (id: string | null) => useThemeStore.getState().activateTheme(id);
const policy = (patch: Partial<SettingsPolicy>) => usePolicyStore.setState({ policy: { ...DEFAULT_POLICY, ...patch }, loaded: true });
const stored = () => JSON.parse(localStorage.getItem('settings-storage')!).state as Record<string, unknown>;
/** The settings file, without which theme is picked: that pick is the user's own setting. */
const exported = () => {
  const { activeThemeId: _, themeChoiceMade: __, ...file } = JSON.parse(settings().exportSettings());
  return file;
};
const stamped = () => Object.keys(JSON.parse(localStorage.getItem('settings-sync-stamps') ?? '{"stamps":{}}').stamps).filter((key) => !/^theme|ThemeId$/.test(key));
function width(wide: boolean) {
  window.matchMedia = vi.fn((query: string) => ({ matches: wide, media: query, addEventListener: () => {}, removeEventListener: () => {} })) as never;
}

beforeEach(() => {
  policy({});
  width(true);
  useThemeStore.setState({ installedThemes: [...builtIn, theme('bolt', LAYOUT), theme('plain')], activeThemeId: null });
  settings().resetToDefaults();
  useSettingsStore.setState({ themeOverrides: {} });
  localStorage.removeItem('settings-sync-stamps');
});

describe('a theme with a layout block', () => {
  it('is in force while it is on, and leaves everything as it was', () => {
    settings().updateSetting('density', 'comfortable');
    const before = { file: exported(), storage: stored(), stamps: stamped() };

    activate('bolt');
    expect(settings()).toMatchObject(LAYOUT);
    expect(document.documentElement.style.getPropertyValue('--density-item-py')).toBe('4px');
    settings().updateSetting('density', 'regular');
    settings().updateSetting('mailLayout', 'split');
    expect(settings()).toMatchObject({ density: 'regular', mailLayout: 'split', statusBar: true });
    expect(exported()).toEqual(before.file);
    expect(stamped()).toEqual(before.stamps);
    expect(settings().explicitSettings).toEqual(['density']);

    activate(null);
    expect(settings()).toMatchObject({ proInterface: false, mailLayout: 'split', density: 'comfortable', statusBar: false, keySet: 'bulwark' });
    expect(document.documentElement.style.getPropertyValue('--density-item-py')).toBe('16px');
    useThemeStore.getState().uninstallTheme('bolt');
    expect(exported()).toEqual(before.file);
    expect(stored()).toEqual(before.storage);
  });

  it('has what was changed under it again when it comes back', () => {
    activate('bolt');
    settings().updateSetting('density', 'comfortable');
    activate('plain');
    expect(settings()).toMatchObject({ density: 'regular', themeLayerId: null });
    activate('bolt');
    expect(settings().density).toBe('comfortable');
    settings().resetSettings(['density']);
    expect(settings()).toMatchObject({ density: 'compact', ownLayout: { density: 'regular' } });
  });

  it('gives way to a policy lock, and to the layout for phones', () => {
    activate('bolt');
    policy({ defaults: { density: 'comfortable' }, restrictions: { density: { locked: true, value: 'comfortable' } } } as never);
    expect(settings()).toMatchObject({ density: 'comfortable', mailLayout: 'horizontal' });
    policy({});
    width(false);
    useSettingsStore.setState({});
    expect(settings()).toMatchObject({ proInterface: false, density: 'regular', themeLayerId: null });
  });

  it('gives way to accessibility settings', () => {
    activate('bolt');
    settings().updateSetting('largeTargets', 'on');
    expect(settings()).toMatchObject({ density: 'regular', mailLayout: 'horizontal' });
    settings().updateSetting('simpleMode', true);
    expect(settings()).toMatchObject({ mailLayout: 'split', statusBar: false });
  });

  it('keeps what arrives from the server for the user, out of sight until it is off', () => {
    activate('bolt');
    settings().importSettings(JSON.stringify({ density: 'extra-compact' }));
    expect(settings().density).toBe('compact');
    activate(null);
    expect(settings().density).toBe('extra-compact');
  });

  it('is there before the first paint of a reload, and not once it is off', async () => {
    const boot = () => { new Function(bootSkeletonScript(bootConfig()))(); return document.documentElement; };
    activate('bolt');
    window.history.replaceState(null, '', '/en');
    expect(boot().getAttribute('data-boot-pro')).toBe('on');
    expect(boot().getAttribute('data-boot-mail-layout')).toBe('horizontal');
    await useSettingsStore.persist.rehydrate();
    expect(settings()).toMatchObject({ ...LAYOUT, ownLayout: { density: 'regular', proInterface: false } });
    activate(null);
    expect(boot().getAttribute('data-boot-pro')).toBeNull();
  });
});

describe('a manifest\'s layout block', () => {
  it('takes what it knows and says what it left out', () => {
    const { layout, warnings } = readThemeLayout({ density: 'compact', mailLayout: 'spiral', cardLines: 3, somethingNew: true });
    expect(layout).toEqual({ density: 'compact', cardLines: 3 });
    expect(warnings).toHaveLength(2);
  });

  it('can set nothing about privacy, security, the network, sync or deleting', () => {
    const asked = { externalContentPolicy: 'allow', trustedSenders: ['a@b'], deleteAction: 'permanent', permanentlyDeleteJunk: true, settingsSyncDisabled: true, sendReadReceipts: 'always', debugMode: true, themeOverrides: {} };
    expect(readThemeLayout(asked).layout).toBeUndefined();
  });

  it('is told before the theme is chosen, whatever it sets', () => {
    expect(themeParts({ proInterface: true, density: 'compact' })).toEqual(['tabs', 'spacing']);
    for (const key of LAYOUT_SETTING_KEYS) expect(themeParts({ [key]: true } as never), key).toHaveLength(1);
  });

  it('validates iconStyle, composeFullArea, composerSendFooter, railSettingsWithApps, listHeaderActions and replyUnderMessage', () => {
    const valid = readThemeLayout({
      iconStyle: 'filled',
      composeFullArea: true,
      composerSendFooter: true,
      replyUnderMessage: false,
      railSettingsWithApps: true,
      listHeaderActions: true,
    });
    expect(valid.warnings).toEqual([]);
    expect(valid.layout).toEqual({
      iconStyle: 'filled',
      composeFullArea: true,
      composerSendFooter: true,
      replyUnderMessage: false,
      railSettingsWithApps: true,
      listHeaderActions: true,
    });

    const invalid = readThemeLayout({
      iconStyle: 'duotone',
      composeFullArea: 'yes',
      composerSendFooter: 1,
      railSettingsWithApps: 'top',
      listHeaderActions: null,
    });
    expect(invalid.layout).toBeUndefined();
    expect(invalid.warnings).toHaveLength(5);
  });

  it('applies and restores the new theme layout options without persisting them to user settings', () => {
    const extra: ThemeLayout = {
      iconStyle: 'filled',
      composeFullArea: true,
      composerSendFooter: true,
      replyUnderMessage: false,
      railSettingsWithApps: true,
      listHeaderActions: true,
    };
    useThemeStore.setState({ installedThemes: [...builtIn, theme('custom-layout', extra), theme('plain')], activeThemeId: null });
    const before = exported();

    activate('custom-layout');
    expect(settings()).toMatchObject(extra);
    expect(exported()).toEqual(before);

    activate(null);
    expect(settings()).toMatchObject({
      iconStyle: 'outline',
      composeFullArea: false,
      composerSendFooter: false,
      replyUnderMessage: true,
      railSettingsWithApps: false,
      listHeaderActions: false,
    });
    expect(exported()).toEqual(before);
  });
});

describe('a setting the theme says nothing about', () => {
  it('goes back to its default under the theme alone, and stays the user\'s own', () => {
    settings().updateSetting('tableColumns', [{ id: 'subject' }, { id: 'date' }]);
    activate('bolt');
    settings().resetSettings(['tableColumns']);
    expect(settings().tableColumns).toHaveLength(8);
    activate(null);
    expect(settings().tableColumns).toEqual([{ id: 'subject' }, { id: 'date' }]);
  });
});

describe('tabs over "Full width"', () => {
  it('take its place on this device, and the choice every device shares stays', () => {
    settings().updateSetting('interfaceLayout', 'mountain-view');
    settings().updateSetting('proInterface', true);
    expect(settings().interfaceLayout).toBe('default');
    expect(exported().interfaceLayout).toBe('mountain-view');
    expect(stored()).toMatchObject({ interfaceLayout: 'mountain-view', proInterface: true });
    settings().updateSetting('proInterface', false);
    expect(settings()).toMatchObject({ interfaceLayout: 'mountain-view', ownLayout: {} });
  });

  it('do so as well when a theme brings them, but not on a phone', () => {
    settings().updateSetting('interfaceLayout', 'mountain-view');
    activate('bolt');
    expect(settings().interfaceLayout).toBe('default');
    width(false);
    policy({});
    expect(settings().interfaceLayout).toBe('mountain-view');
  });
});
