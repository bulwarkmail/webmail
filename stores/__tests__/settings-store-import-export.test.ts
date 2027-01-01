import { beforeEach, describe, expect, it } from 'vitest';
import { addOwnTag, removeOwnTag, updateOwnTag } from '@/stores/own-tags';
import { useSettingsStore } from '../settings-store';
import { useThemeStore } from '../theme-store';
import { DEFAULT_SETTINGS, DEVICE_LOCAL_SETTING_KEYS, effectiveMailLayout, type SettingsState } from '../settings-state';
import { DEFAULT_KEYWORDS, DEV_KEYWORDS, KEYWORD_PALETTE, KEYWORD_PALETTE_ROWS } from '../settings-keywords';
import { DEFAULT_DENSITY, densityVarsFor, type Density } from '@/lib/density';

// What an export file and a server copy carry, and how one is taken in.

const settings = () => useSettingsStore.getState();
const imports = (blob: unknown, opts?: { serverAccountId: string }) => settings().importSettings(JSON.stringify(blob), opts);

beforeEach(() => {
  localStorage.clear();
  settings().resetToDefaults();
});

describe('settings export', () => {
  // Each of these is a choice that has to reach the server copy, or another
  // device (or a restore) quietly goes back to the default.
  const CHOSEN = {
    quickReplyEnabled: false,
    mailAttachmentAction: 'download',
    calendarInvitationParsingEnabled: false,
    autoSelectReplyIdentity: true,
    faviconUnreadBadge: false,
    permanentlyDeleteJunk: true,
    compactSharedMailboxes: true,
    nestedTags: true,
    pushNotifyInboxOnly: true,
    signatureNewMailEnabled: false,
    signatureReplyForwardEnabled: false,
    signatureSeparatorEnabled: false,
    // #1965, #1228, #507: kept per login.
    favoriteFolders: { 'a@h': ['budget', 'inbox'] },
    hiddenSharedMailAccounts: { 'a@h': ['g1'] },
    sharedMailAccountOrder: { 'a@h': ['g2', 'g1'] },
    preferredIdentityIds: { 'acct-1': 'b' },
  };

  it('carries these settings in a file and in the sync snapshot, and an import brings them back', () => {
    useSettingsStore.setState(CHOSEN as Partial<SettingsState>);
    const file = settings().exportSettings();
    expect(JSON.parse(file)).toMatchObject(CHOSEN);
    expect(JSON.parse(settings().exportSettings({ forSync: true }))).toMatchObject(CHOSEN);

    settings().resetToDefaults();
    expect(settings().importSettings(file)).toBe(true);
    expect(settings()).toMatchObject(CHOSEN);
  });

  it('carries every setting that is not kept per device', () => {
    const exported = JSON.parse(settings().exportSettings());
    const missing = Object.keys(DEFAULT_SETTINGS).filter((key) => !(key in exported) && !DEVICE_LOCAL_SETTING_KEYS.has(key));
    expect(missing).toEqual([]);
  });

  it('ignores a download setting of another type', () => {
    expect(imports({ emailDownloadTemplate: 5, filenameLowercase: 'yes', postExportAction: 'burn' })).toBe(true);
    const { emailDownloadTemplate, filenameLowercase, postExportAction } = DEFAULT_SETTINGS;
    expect(settings()).toMatchObject({ emailDownloadTemplate, filenameLowercase, postExportAction });
  });

  it('restores custom colours for both modes from a settings file without adding them to a sync push', () => {
    const theme = useThemeStore.getState();
    theme.activateTheme(null);
    theme.setCustomToken(null, 'light', 'primary', '#147852');
    theme.setCustomToken(null, 'dark', 'primary', '#abcdef');
    const file = settings().exportSettings();
    expect(JSON.parse(settings().exportSettings({ forSync: true }))).not.toHaveProperty('customTokens');
    theme.resetCustomTokens(null);
    expect(settings().importSettings(file)).toBe(true);
    expect(useThemeStore.getState().customTokens.default).toEqual({ light: { primary: '#147852' }, dark: { primary: '#abcdef' } });
    expect(document.getElementById('active-theme')?.textContent).toContain('#147852');
    theme.resetCustomTokens(null);
  });

  it('keeps the theme when the file names a mode this build does not know', () => {
    useThemeStore.getState().setTheme('dark', { chosen: true });
    expect(imports({ theme: 'future-mode' })).toBe(true);
    expect(useThemeStore.getState().theme).toBe('dark');
  });

  it.each([
    ['plainLanguage', true],
    ['autoSaveDraftInterval', 60000],
    ['attachmentPosition', 'below-message'],
  ] as const)('recognises an old file containing only %s without restoring the retired setting', (key, value) => {
    expect(imports({ [key]: value })).toBe(true);
    expect(settings()).not.toHaveProperty(key);
  });

  it('resets the theme pick from a file containing only the choice flag', () => {
    useThemeStore.setState({ themeChoiceMade: true });
    expect(imports({ themeChoiceMade: false })).toBe(true);
    expect(useThemeStore.getState().themeChoiceMade).toBe(false);
  });

  it.each([
    ['themeChosen', false],
    ['deletedTemplateIds', {}],
    ['deletedSubscriptionIds', {}],
  ] as const)('recognises a file containing only %s from another store', (key, value) => {
    expect(imports({ [key]: value })).toBe(true);
  });

  it('refuses a file without any settings, but not an account\'s empty copy', () => {
    expect(imports({})).toBe(false);
    expect(imports({ hello: 'world' })).toBe(false);
    expect(imports([])).toBe(false);
    expect(imports({ hello: 'world' }, { serverAccountId: 'a' })).toBe(true);
  });

  it('ignores a value for deleting junk for good that is not a boolean', () => {
    expect(imports({ permanentlyDeleteJunk: 'yes' })).toBe(true);
    expect(settings().permanentlyDeleteJunk).toBe(false);
  });

  it.each(['trustedSenders', 'emailKeywords', 'sidebarApps', 'attachmentReminderKeywords'] as const)('keeps %s when the file has no list for it', (key) => {
    const before = settings()[key];
    for (const value of [null, 'x', { a: 1 }]) {
      expect(imports({ [key]: value })).toBe(true);
      expect(settings()[key]).toEqual(before);
    }
    expect(settings().isSenderTrusted('a@example.org')).toBe(false);
  });

  it('takes the usable entries of these lists and leaves the others out', () => {
    const app = { id: 'wiki', name: 'Wiki', url: 'https://wiki.example.org/', icon: 'Globe', openMode: 'inline', showOnMobile: true };
    const tag = { id: 'work', label: 'Work', color: '#aabbcc', visibility: 'unread', addedBy: 'plugin-a' };
    expect(imports({
      trustedSenders: ['a@example.org', null, 5, '@example.net'],
      attachmentReminderKeywords: [null, 'enclosed', 5],
      hiddenCompanyCalendars: [null, 'holidays'],
      attachmentActions: ['download', null],
      emailKeywords: [tag, null, { id: 7, label: 'No id' }, { id: 'plain', label: 'Plain' }],
      sidebarApps: [app, null, { ...app, id: 'bad', url: 'javascript:alert(1)' }],
    })).toBe(true);
    expect(settings().trustedSenders).toEqual(['a@example.org', '@example.net']);
    expect(settings().attachmentReminderKeywords).toEqual(['enclosed']);
    expect(settings().hiddenCompanyCalendars).toEqual(['holidays']);
    expect(settings().attachmentActions).toEqual(['download']);
    expect(settings().emailKeywords).toEqual([tag, { id: 'plain', label: 'Plain', color: 'gray' }]);
    expect(settings().sidebarApps).toEqual([app]);
  });
});

describe('per-login maps', () => {
  // JMAP accountIds are only unique on one server, so these are keyed per
  // login, and each login's server copy is authoritative only for its own
  // entry: the last account to load must not clobber the others (#507, #1228).
  it("a server load takes only that login's entry of each map", () => {
    useSettingsStore.setState({
      preferredIdentityIds: { 'a@h': 'idA', 'b@h': 'idB' },
      allMailFolderIds: { 'a@h': ['x'], 'b@h': ['y'] },
      hiddenSharedMailAccounts: { 'a@h': ['g1'] },
      sharedMailAccountOrder: { 'a@h': ['g2', 'g1'] },
      favoriteFolders: { 'a@h': ['budget', 'inbox'] },
    });
    // What earlier server loads left, not changes made on this device.
    localStorage.removeItem('settings-sync-stamps');

    imports({
      preferredIdentityIds: { 'a@h': 'STALE', 'b@h': 'idB2' },
      allMailFolderIds: { 'a@h': ['STALE'], 'b@h': ['y2'] },
      hiddenSharedMailAccounts: { 'a@h': ['stale'], 'b@h': ['g2'] },
      sharedMailAccountOrder: { 'a@h': ['stale'], 'b@h': ['g3', 'g4'] },
      favoriteFolders: { 'a@h': ['stale'], 'b@h': ['team-1'] },
    }, { serverAccountId: 'b@h' });

    expect(settings()).toMatchObject({
      preferredIdentityIds: { 'a@h': 'idA', 'b@h': 'idB2' },
      allMailFolderIds: { 'a@h': ['x'], 'b@h': ['y2'] },
      hiddenSharedMailAccounts: { 'a@h': ['g1'], 'b@h': ['g2'] },
      sharedMailAccountOrder: { 'a@h': ['g2', 'g1'], 'b@h': ['g3', 'g4'] },
      favoriteFolders: { 'a@h': ['budget', 'inbox'], 'b@h': ['team-1'] },
    });
  });

  it('a file import (no serverAccountId) still replaces the whole map', () => {
    useSettingsStore.setState({ preferredIdentityIds: { 'a@h': 'idA' } });
    imports({ preferredIdentityIds: { 'b@h': 'idB' } });
    expect(settings().preferredIdentityIds).toEqual({ 'b@h': 'idB' });
  });

  it('ignores a value that is not a per-login record, such as the legacy global array', () => {
    const before = {
      allMailFolderIds: { 'acct-1': ['inbox'] },
      preferredIdentityIds: { 'acct-1': 'b' },
      hiddenSharedMailAccounts: { 'a@h': ['g1'] },
      sharedMailAccountOrder: { 'a@h': ['g2', 'g1'] },
      favoriteFolders: { 'a@h': ['budget'] },
    };
    useSettingsStore.setState(before);
    expect(imports({
      allMailFolderIds: ['inbox', 'sent'],
      preferredIdentityIds: ['b'],
      hiddenSharedMailAccounts: ['g2'],
      sharedMailAccountOrder: ['g3'],
      favoriteFolders: ['x'],
    })).toBe(true);
    expect(settings()).toMatchObject(before);
  });

  it('drops favourite folder ids that are no folder ids, and repeats', () => {
    imports({ favoriteFolders: { 'a@h': ['x', 5, 'x'] } });
    expect(settings().favoriteFolders).toEqual({ 'a@h': ['x'] });
  });

  it('coerces a stored non-record to an empty map when the page loads', async () => {
    const version = useSettingsStore.persist.getOptions().version;
    localStorage.setItem('settings-storage', JSON.stringify({ state: { sharedMailAccountOrder: ['g1'] }, version }));
    await useSettingsStore.persist.rehydrate();
    expect(settings().sharedMailAccountOrder).toEqual({});
  });
});

// A density this build doesn't know comes from a newer build (server sync,
// an export) or stays behind in the browser after a downgrade. It must not
// reach the page: the spacing tables, the row-height guess and the settings
// sample all look the value up and break on a miss.
describe('a density this build does not know', () => {
  beforeEach(() => {
    useSettingsStore.setState({ density: 'compact' });
  });

  it('is ignored by an import or a server load', () => {
    imports({ density: 'future-density' }, { serverAccountId: 'a@h' });
    expect(settings().density).toBe('compact');
  });

  it('is put back to regular when the page loads', async () => {
    const version = useSettingsStore.persist.getOptions().version;
    localStorage.setItem('settings-storage', JSON.stringify({ state: { density: 'future-density' }, version }));
    await useSettingsStore.persist.rehydrate();
    expect(settings().density).toBe('regular');
  });

  it('gets the regular spacing', () => {
    expect(densityVarsFor('future-density' as Density, 'default')).toEqual(DEFAULT_DENSITY.regular);
  });
});

// Mountain View has three row rhythms of its own and the app has four
// densities. The four are laid over its scale rather than left meaning
// whatever they meant in the default layout.
describe('densities in Mountain View', () => {
  const row = (density: Density) => Number.parseInt(densityVarsFor(density, 'mountain-view')['--list-item-height'], 10);

  it('keeps every step distinct and in order, so all four settings still do something', () => {
    const heights = (['extra-compact', 'compact', 'regular', 'comfortable'] as Density[]).map(row);
    expect(new Set(heights).size).toBe(4);
    expect([...heights]).toEqual([...heights].sort((a, b) => a - b));
  });

  it('restates only the vertical rhythm, not the rest of the spacing', () => {
    const mountainView = densityVarsFor('regular', 'mountain-view');
    const standard = densityVarsFor('regular', 'default');
    expect(mountainView['--density-card-p']).toBe(standard['--density-card-p']);
    expect(mountainView['--density-sidebar-py']).toBe(standard['--density-sidebar-py']);
    expect(mountainView['--density-item-py']).not.toBe(standard['--density-item-py']);
  });
});

describe('tag definitions', () => {
  beforeEach(() => {
    useSettingsStore.setState({ emailKeywords: [...DEFAULT_KEYWORDS] });
  });

  it('gives every built-in and dev tag a palette colour and a unique id', () => {
    for (const list of [DEFAULT_KEYWORDS, DEV_KEYWORDS]) {
      const ids = list.map((k) => k.id);
      expect(new Set(ids).size).toBe(ids.length);
      list.forEach((kw) => expect(KEYWORD_PALETTE[kw.color], kw.id).toBeDefined());
    }
  });

  it('lays every palette row out in the same hue order, each key resolving', () => {
    const [light, base, dark] = KEYWORD_PALETTE_ROWS;
    expect(light).toEqual(base.map((key) => `${key}-light`));
    expect(dark).toEqual(base.map((key) => `${key}-dark`));
    KEYWORD_PALETTE_ROWS.flat().forEach((key) => expect(KEYWORD_PALETTE[key], key).toBeDefined());
  });

  it('adds a tag, but not one whose id is taken', () => {
    const custom = { id: 'custom', label: 'Custom', color: 'teal' };
    addOwnTag(custom);
    addOwnTag({ id: 'red', label: 'Another Red', color: 'red' });
    expect(settings().emailKeywords).toEqual([...DEFAULT_KEYWORDS, custom]);
  });

  it('updates only the fields given, of only that tag', () => {
    updateOwnTag('red', { label: 'Crimson' });
    updateOwnTag('green', { label: 'Emerald', color: 'teal' });
    expect(settings().emailKeywords.find((k) => k.id === 'red')).toEqual({ id: 'red', label: 'Crimson', color: 'red' });
    expect(settings().emailKeywords.find((k) => k.id === 'green')).toEqual({ id: 'green', label: 'Emerald', color: 'teal' });
    expect(settings().emailKeywords.find((k) => k.id === 'blue')?.label).toBe('Blue');
  });

  it('removes a tag and keeps the order of the rest', () => {
    removeOwnTag('green');
    expect(settings().emailKeywords.map((k) => k.id)).toEqual(['red', 'orange', 'yellow', 'blue', 'purple', 'pink']);
  });
});

describe('simple mode layout (CO-12)', () => {
  it('shows one column: the list, then the message in its place', () => {
    expect(effectiveMailLayout('split', 'default', true)).toBe('focus');
    expect(effectiveMailLayout('horizontal', 'default', true)).toBe('focus');
  });
});
