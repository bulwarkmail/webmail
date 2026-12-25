import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const apiFetch = vi.hoisted(() => vi.fn());
vi.mock('@/lib/browser-navigation', () => ({ apiFetch }));

import { useSettingsStore } from '../settings-store';
import { DEFAULT_KEYWORDS } from '../settings-keywords';
import { adminPolicyPatch, adminPolicyReleasePatch, legacyExplicitSettings, sameSettingValue } from '../settings-policy';
import { migrateSettings, migrateUntrackedKeywords } from '../settings-migrations';
import { usePolicyStore } from '../policy-store';
import { DEFAULT_POLICY, type SettingsPolicy } from '@/lib/admin/types';

// #1248: `policy.defaults` from policy.json never reached the settings store.

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

let serverFiles: Record<string, unknown> = {};

function loadPolicy(patch: Partial<SettingsPolicy>) {
  usePolicyStore.setState({ policy: { ...DEFAULT_POLICY, ...patch }, loaded: true });
}

async function signIn(username: string) {
  const serverUrl = 'https://mail.example.com';
  await useSettingsStore.getState().loadFromServer(username, serverUrl).finally(() => {
    useSettingsStore.getState().enableSync(username, serverUrl);
  });
}

const settings = () => useSettingsStore.getState();

beforeEach(() => {
  localStorage.clear();
  serverFiles = {};
  apiFetch.mockReset();
  apiFetch.mockImplementation(async (_url: string, init?: RequestInit) => {
    if (init?.method === 'POST') return json({ ok: true });
    const username = (init?.headers as Record<string, string>)['x-settings-username'];
    return json({ settings: serverFiles[username] ?? null });
  });
  usePolicyStore.setState({ policy: { ...DEFAULT_POLICY }, loaded: false });
  useSettingsStore.getState().disableSync();
  useSettingsStore.getState().resetToDefaults();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('admin policy defaults (#1248)', () => {
  it('applies a default to a user who never changed the setting', () => {
    expect(settings().showSharedMailAccounts).toBe(true);
    loadPolicy({ defaults: { showSharedMailAccounts: false, enableUnifiedMailbox: true } });
    expect(settings().showSharedMailAccounts).toBe(false);
    expect(settings().enableUnifiedMailbox).toBe(true);
  });

  it('starts users of a domain whose admin picked "Users choose" with the detected writing language', () => {
    loadPolicy({ defaults: { writingLanguage: 'de-DE' } });
    expect(settings().writingLanguage).toBe('de-DE');
    loadPolicy({ defaults: { writingLanguage: '' } });
    expect(settings().writingLanguage).toBe('auto');
  });

  it('keeps a value the user chose, even the build default', () => {
    settings().updateSetting('showSharedMailAccounts', true);
    loadPolicy({ defaults: { showSharedMailAccounts: false } });
    expect(settings().showSharedMailAccounts).toBe(true);
  });

  it('keeps a choice made after the default applied when the policy loads again', () => {
    loadPolicy({ defaults: { showSharedMailAccounts: false } });
    settings().updateSetting('showSharedMailAccounts', true);
    loadPolicy({ defaults: { showSharedMailAccounts: false } });
    expect(settings().showSharedMailAccounts).toBe(true);
  });

  it('follows the operator changing a default the user never touched', () => {
    loadPolicy({ defaults: { deleteAction: 'trash-and-read' } });
    expect(settings().deleteAction).toBe('trash-and-read');
    loadPolicy({ defaults: { deleteAction: 'permanent' } });
    expect(settings().deleteAction).toBe('permanent');
  });

  it('ignores keys that are not settings and values of the wrong type', () => {
    const updateSetting = settings().updateSetting;
    loadPolicy({
      defaults: {
        updateSetting: 'boom',
        explicitSettings: 'boom',
        notASetting: true,
        showSharedMailAccounts: 'no',
        emailsPerPage: '25',
        emailKeywords: [],
        sendDelaySeconds: 15,
      },
    });
    expect(settings().updateSetting).toBe(updateSetting);
    expect(settings().explicitSettings).toEqual([]);
    expect('notASetting' in settings()).toBe(false);
    expect(settings().showSharedMailAccounts).toBe(true);
    expect(settings().emailsPerPage).toBe(50);
    expect(settings().sendDelaySeconds).toBe(5);
  });

  it('presets quoted text in replies to expanded, and refuses other values (#1800)', () => {
    expect(settings().replyQuoteDisplay).toBe('collapsed');
    loadPolicy({ defaults: { replyQuoteDisplay: 'open' } });
    expect(settings().replyQuoteDisplay).toBe('collapsed');
    loadPolicy({ defaults: { replyQuoteDisplay: 'expanded' } });
    expect(settings().replyQuoteDisplay).toBe('expanded');
    settings().updateSetting('replyQuoteDisplay', 'collapsed');
    loadPolicy({ defaults: { replyQuoteDisplay: 'expanded' } });
    expect(settings().replyQuoteDisplay).toBe('collapsed');
  });

  it('presets the hover actions, a list setting (#1564)', () => {
    loadPolicy({ defaults: { hoverActions: ['delete', 'star', 'markRead', 'archive', 'tag', 'spam'] } });
    expect(settings().hoverActions).toEqual(['delete', 'star', 'markRead', 'archive', 'tag', 'spam']);
    expect(settings().explicitSettings).toEqual([]);
  });

  it('keeps hover actions the user chose over the preset', () => {
    settings().updateSetting('hoverActions', ['delete']);
    loadPolicy({ defaults: { hoverActions: ['delete', 'spam'] } });
    expect(settings().hoverActions).toEqual(['delete']);
  });

  it('skips a hover action preset with an unknown or repeated action, and says so', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    loadPolicy({ defaults: { hoverActions: ['delete', 'launchRockets'] } });
    expect(settings().hoverActions).toEqual(['delete', 'star', 'markRead', 'archive']);
    loadPolicy({ defaults: { hoverActions: ['delete', 'delete'] } });
    expect(settings().hoverActions).toEqual(['delete', 'star', 'markRead', 'archive']);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('defaults.hoverActions'));
    warn.mockRestore();
  });

  it('presets where the team and plugin buttons go, as the setting keeps them (#2136)', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    loadPolicy({ defaults: { hoverActions: ['delete', 'plugin:snooze'] } });
    expect(settings().hoverActions).toEqual(['delete', 'star', 'markRead', 'archive']);
    warn.mockRestore();
    const order = ['delete', 'star', 'markRead', 'plugin:snooze:snooze', 'archive', 'team'];
    loadPolicy({ defaults: { hoverActions: order } });
    expect(settings().hoverActions).toEqual(order);
  });

  it('puts the built-in hover actions back when the preset goes', () => {
    loadPolicy({ defaults: { hoverActions: ['spam'] } });
    expect(settings().hoverActions).toEqual(['spam']);
    loadPolicy({ defaults: {} });
    expect(settings().hoverActions).toEqual(['delete', 'star', 'markRead', 'archive']);
  });

  it('presets the attachment reminder words for a user who never changed them (#1672)', () => {
    loadPolicy({ defaults: { attachmentReminderKeywords: ['anbei', 'In der Anlage ', 'beigefügt'] } });
    expect(settings().attachmentReminderKeywords).toEqual(['anbei', 'in der anlage', 'beigefügt']);
    expect(settings().explicitSettings).toEqual([]);
  });

  it('keeps attachment reminder words the user saved over the preset (#1672)', () => {
    settings().updateSetting('attachmentReminderKeywords', ['anhang']);
    loadPolicy({ defaults: { attachmentReminderKeywords: ['anbei', 'beigefügt'] } });
    expect(settings().attachmentReminderKeywords).toEqual(['anhang']);
  });

  it('skips attachment reminder words that are repeated or too long, and says so (#1672)', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const builtIn = [...settings().attachmentReminderKeywords];
    loadPolicy({ defaults: { attachmentReminderKeywords: ['anbei', 'Anbei'] } });
    expect(settings().attachmentReminderKeywords).toEqual(builtIn);
    loadPolicy({ defaults: { attachmentReminderKeywords: ['x'.repeat(41)] } });
    expect(settings().attachmentReminderKeywords).toEqual(builtIn);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('defaults.attachmentReminderKeywords'));
    warn.mockRestore();
  });

  it('presets the working days, a list of numbers (#1672)', () => {
    loadPolicy({ defaults: { calendarWorkingDays: [0, 1, 2, 3, 4] } });
    expect(settings().calendarWorkingDays).toEqual([0, 1, 2, 3, 4]);
  });

  it('skips working days that are no day of the week', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    loadPolicy({ defaults: { calendarWorkingDays: [1, 7] } });
    expect(settings().calendarWorkingDays).toEqual([1, 2, 3, 4, 5]);
    loadPolicy({ defaults: { calendarWorkingDays: [] } });
    expect(settings().calendarWorkingDays).toEqual([1, 2, 3, 4, 5]);
    warn.mockRestore();
  });

  it('respects the allowed values of a restriction', () => {
    loadPolicy({
      defaults: { emailsPerPage: 500 },
      restrictions: { emailsPerPage: { max: 100 } },
    });
    expect(settings().emailsPerPage).toBe(50);
  });

  it('enforces a locked value over the user\'s choice', () => {
    settings().updateSetting('deleteAction', 'permanent');
    loadPolicy({ restrictions: { deleteAction: { locked: true, value: 'trash' } } });
    expect(settings().deleteAction).toBe('trash');
  });

  it('enforces the default of a locked setting that has no value of its own', () => {
    settings().updateSetting('showSharedMailAccounts', true);
    loadPolicy({
      defaults: { showSharedMailAccounts: false },
      restrictions: { showSharedMailAccounts: { locked: true } },
    });
    expect(settings().showSharedMailAccounts).toBe(false);
  });

  it('lands on the operator default after a reset', () => {
    loadPolicy({ defaults: { showSharedMailAccounts: false } });
    settings().updateSetting('showSharedMailAccounts', true);
    settings().resetToDefaults();
    expect(settings().showSharedMailAccounts).toBe(false);
    expect(settings().explicitSettings).toEqual([]);
  });

  it('syncs which settings the user chose', () => {
    settings().updateSetting('showSharedMailAccounts', false);
    expect(JSON.parse(settings().exportSettings()).explicitSettings).toEqual(['showSharedMailAccounts']);
  });
});

describe('admin policy defaults and the server copy (#1248)', () => {
  it('applies to an account signing in for the first time in a browser another account used', async () => {
    serverFiles['a@example.com'] = { fontSize: 'large' };
    await signIn('a@example.com');
    loadPolicy({ defaults: { showSharedMailAccounts: false } });
    settings().updateSetting('showSharedMailAccounts', true);

    // b has no server settings yet and starts from defaults (#1185): the
    // operator's, not the build's.
    useSettingsStore.getState().disableSync();
    await signIn('b@example.com');
    expect(settings().showSharedMailAccounts).toBe(false);
    expect(settings().fontSize).toBe('medium');
  });

  it('applies over a server copy written before the default existed', async () => {
    loadPolicy({ defaults: { showSharedMailAccounts: false, deleteAction: 'trash-and-read' } });
    // Written by a build without explicitSettings: the build default for
    // showSharedMailAccounts, a choice of its own for deleteAction.
    serverFiles['a@example.com'] = { showSharedMailAccounts: true, deleteAction: 'permanent' };
    await signIn('a@example.com');
    expect(settings().showSharedMailAccounts).toBe(false);
    expect(settings().deleteAction).toBe('permanent');
    expect(settings().explicitSettings).toEqual(['deleteAction']);
  });

  it('keeps a choice the server copy records, even the build default', async () => {
    loadPolicy({ defaults: { showSharedMailAccounts: false } });
    serverFiles['a@example.com'] = { showSharedMailAccounts: true, explicitSettings: ['showSharedMailAccounts'] };
    await signIn('a@example.com');
    expect(settings().showSharedMailAccounts).toBe(true);
  });

  it('applies when the policy arrives after the server copy', async () => {
    serverFiles['a@example.com'] = { showSharedMailAccounts: true, explicitSettings: [] };
    await signIn('a@example.com');
    expect(settings().showSharedMailAccounts).toBe(true);
    loadPolicy({ defaults: { showSharedMailAccounts: false } });
    expect(settings().showSharedMailAccounts).toBe(false);
  });

  it('gives a list preset to an account without a server copy, and keeps a saved list (#1672)', async () => {
    loadPolicy({ defaults: { attachmentReminderKeywords: ['anbei', 'beigefügt'] } });
    await signIn('new@example.com');
    expect(settings().attachmentReminderKeywords).toEqual(['anbei', 'beigefügt']);

    useSettingsStore.getState().disableSync();
    serverFiles['old@example.com'] = { attachmentReminderKeywords: ['anhang'], explicitSettings: ['attachmentReminderKeywords'] };
    await signIn('old@example.com');
    expect(settings().attachmentReminderKeywords).toEqual(['anhang']);
  });
});

describe('settings stored before #1248', () => {
  it('counts a value that differs from the build default as the user\'s choice', () => {
    const migrated = migrateSettings(
      { showSharedMailAccounts: false, deleteAction: 'trash', density: 'compact', preferredIdentityIds: {} },
      7,
    );
    expect([...migrated.explicitSettings].sort()).toEqual(['density', 'showSharedMailAccounts']);
  });
});

describe('accessibility settings and the admin policy', () => {
  it('presets an accessibility option for users who never set it', () => {
    loadPolicy({ defaults: { fontSize: 'x-large', contrast: 'more' } });
    expect(settings().fontSize).toBe('x-large');
    expect(settings().contrast).toBe('more');
  });

  it("treats a lock on text size as a default, so the user's own choice wins", () => {
    settings().updateSetting('fontSize', 'huge');
    loadPolicy({ restrictions: { fontSize: { locked: true, value: 'small' } } });
    expect(settings().fontSize).toBe('huge');
  });

  it('still enforces a lock on single-key shortcuts', () => {
    settings().updateSetting('singleKeyShortcuts', true);
    loadPolicy({ restrictions: { singleKeyShortcuts: { locked: true, value: false } } });
    expect(settings().singleKeyShortcuts).toBe(false);
  });

  it('applies a preset written for the old Animations switch', () => {
    loadPolicy({ defaults: { animationsEnabled: false } });
    expect(settings().reduceMotion).toBe('on');
  });

  it('ignores a preset value the page does not know', () => {
    loadPolicy({ defaults: { fontSize: 'enormous' } });
    expect(settings().fontSize).toBe('medium');
    loadPolicy({ defaults: { density: 'future-density' } });
    expect(settings().density).toBe('regular');
  });

  it('keeps toasts at least as long as the minimum an admin sets', () => {
    loadPolicy({ restrictions: { toastDuration: { locked: true, value: 5, min: 20 } } });
    expect(settings().toastDuration).toBe(5);
    loadPolicy({ restrictions: { toastDuration: { locked: true, value: 0, min: 20 } } });
    expect(settings().toastDuration).toBe(0);
  });
});

describe('settings export', () => {
  it('syncs always-light mail, toolbar labels and the accessibility options', () => {
    settings().updateSetting('emailAlwaysLightMode', true);
    settings().updateSetting('showToolbarLabels', false);
    settings().updateSetting('appFont', 'atkinson');
    const exported = JSON.parse(settings().exportSettings());
    expect(exported.emailAlwaysLightMode).toBe(true);
    expect(exported.showToolbarLabels).toBe(false);
    expect(exported.appFont).toBe('atkinson');
    expect(exported.reduceMotion).toBe('system');
  });

  it('keeps the current value when an import carries one the page does not know', () => {
    settings().updateSetting('fontSize', 'large');
    settings().importSettings(JSON.stringify({ fontSize: 'enormous', appFont: 'comic-sans' }));
    expect(settings().fontSize).toBe('large');
    expect(settings().appFont).toBe('default');
  });
});

// #1612: new accounts start with the seven colour tags, or the admin's list.

const SEVEN = DEFAULT_KEYWORDS.map((k) => ({ ...k }));
const ADMIN_TAGS = [
  { id: 'clients', label: 'Clients', color: 'teal' },
  { id: 'internal', label: 'Internal', color: 'gray-dark' },
];

describe('the built-in tag list', () => {
  it('gives a new account the seven colour tags when the admin sets none', () => {
    expect(settings().emailKeywords).toEqual(SEVEN);
    expect(settings().explicitSettings).not.toContain('emailKeywords');
    settings().addKeyword({ id: 'work', label: 'Work', color: 'blue' });
    expect(settings().emailKeywords).toEqual([...SEVEN, { id: 'work', label: 'Work', color: 'blue' }]);
  });

  it('exports the marker that tag choices are recorded', () => {
    const exported = JSON.parse(settings().exportSettings());
    expect(exported.emailKeywordsChoiceTracked).toBe(true);
    expect(exported.emailKeywords).toEqual(SEVEN);
  });
});

describe('defaults.emailKeywords', () => {
  it('gives a new account exactly the admin list, in its order', () => {
    loadPolicy({ defaults: { emailKeywords: ADMIN_TAGS } });
    expect(settings().emailKeywords).toEqual(ADMIN_TAGS);
    expect(settings().explicitSettings).not.toContain('emailKeywords');
  });

  it('applies only the id, name and colour of each tag', () => {
    loadPolicy({
      defaults: { emailKeywords: [{ id: 'clients', label: ' Clients ', color: 'teal', visibility: 'hide', addedBy: 'x', extra: 1 }] },
    });
    expect(settings().emailKeywords).toEqual([{ id: 'clients', label: 'Clients', color: 'teal' }]);
  });

  it('follows the admin changing the list and goes back to the seven when it is removed', () => {
    loadPolicy({ defaults: { emailKeywords: ADMIN_TAGS } });
    loadPolicy({ defaults: { emailKeywords: [ADMIN_TAGS[1]] } });
    expect(settings().emailKeywords).toEqual([ADMIN_TAGS[1]]);
    loadPolicy({ defaults: {} });
    expect(settings().emailKeywords).toEqual(SEVEN);
  });

  it.each([
    ['adds', () => settings().addKeyword({ id: 'work', label: 'Work', color: 'blue' })],
    ['edits', () => settings().updateKeyword('clients', { color: 'red' })],
    ['renames', () => settings().renameKeyword('clients', { id: 'customers', label: 'Customers', color: 'teal' })],
    ['removes', () => settings().removeKeyword('internal')],
    ['reorders', () => settings().reorderKeywords([...settings().emailKeywords].reverse())],
  ])('stops following the admin list once the user %s a tag', (_name, edit) => {
    loadPolicy({ defaults: { emailKeywords: ADMIN_TAGS } });
    edit();
    expect(settings().explicitSettings).toContain('emailKeywords');
    const mine = settings().emailKeywords;
    loadPolicy({ defaults: { emailKeywords: [{ id: 'other', label: 'Other', color: 'pink' }] } });
    expect(settings().emailKeywords).toEqual(mine);
    loadPolicy({ defaults: {} });
    expect(settings().emailKeywords).toEqual(mine);
  });

  it('skips an invalid list with a warning and keeps the built-in one', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    loadPolicy({ defaults: { emailKeywords: [{ id: 'a', label: 'A', color: 'chartreuse' }] } });
    expect(settings().emailKeywords).toEqual(SEVEN);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('defaults.emailKeywords'));
  });

  it.each([
    ['not a list', 'red'],
    ['a colour outside the palette', [{ id: 'a', label: 'A', color: 'chartreuse' }]],
    ['a repeated id, without case', [{ id: 'a', label: 'A', color: 'red' }, { id: 'A', label: 'B', color: 'blue' }]],
    ['an empty name', [{ id: 'a', label: '  ', color: 'red' }]],
    ['a missing name', [{ id: 'a', color: 'red' }]],
    ['a name that is too long', [{ id: 'a', label: 'x'.repeat(256), color: 'red' }]],
    ['an id that is no keyword', [{ id: 'a b', label: 'A', color: 'red' }]],
    ['an empty id', [{ id: '', label: 'A', color: 'red' }]],
    ['an entry that is no object', ['red']],
    ['more than 50 tags', Array.from({ length: 51 }, (_, i) => ({ id: `t${i}`, label: `T${i}`, color: 'red' }))],
  ])('does not apply %s', (_name, value) => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(adminPolicyPatch({ emailKeywords: [], explicitSettings: [] }, { defaults: { emailKeywords: value } })).toEqual({});
  });

  it('applies an empty list over the tags of a user who never chose them', () => {
    expect(adminPolicyPatch({ emailKeywords: ADMIN_TAGS, explicitSettings: [] }, { defaults: { emailKeywords: [] } }))
      .toEqual({ emailKeywords: [] });
  });

  it('skips a user who chose their tags', () => {
    expect(adminPolicyPatch({ emailKeywords: SEVEN, explicitSettings: ['emailKeywords'] }, { defaults: { emailKeywords: ADMIN_TAGS } }))
      .toEqual({});
  });

  it('cannot lock the tag list', () => {
    const patch = adminPolicyPatch(
      { emailKeywords: SEVEN, explicitSettings: ['emailKeywords'] },
      { defaults: { emailKeywords: ADMIN_TAGS }, restrictions: { emailKeywords: { locked: true, value: ADMIN_TAGS } } },
    );
    expect(patch).toEqual({});
  });

  it('ignores a policy setting the marker', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(adminPolicyPatch({ emailKeywordsChoiceTracked: true, explicitSettings: [] }, { defaults: { emailKeywordsChoiceTracked: false } }))
      .toEqual({});
  });

  it('puts the seven back when the admin list goes', () => {
    const state = { emailKeywords: ADMIN_TAGS.map((k) => ({ ...k })), explicitSettings: [] };
    expect(adminPolicyReleasePatch(state, { defaults: { emailKeywords: ADMIN_TAGS } }, { defaults: {} }))
      .toEqual({ emailKeywords: SEVEN });
    // A list the user has since chosen, or one that no longer matches, stays.
    expect(adminPolicyReleasePatch({ ...state, explicitSettings: ['emailKeywords'] }, { defaults: { emailKeywords: ADMIN_TAGS } }, { defaults: {} }))
      .toEqual({});
    expect(adminPolicyReleasePatch({ ...state, emailKeywords: SEVEN }, { defaults: { emailKeywords: ADMIN_TAGS } }, { defaults: {} }))
      .toEqual({});
  });
});

describe('sameSettingValue', () => {
  it('compares tags by id, name and colour', () => {
    expect(sameSettingValue(ADMIN_TAGS.map((k) => ({ ...k })), ADMIN_TAGS)).toBe(true);
    expect(sameSettingValue([{ ...ADMIN_TAGS[0], visibility: 'hide' }], [ADMIN_TAGS[0]])).toBe(true);
    expect(sameSettingValue([{ ...ADMIN_TAGS[0], color: 'red' }], [ADMIN_TAGS[0]])).toBe(false);
    expect(sameSettingValue([{ ...ADMIN_TAGS[0], label: 'Other' }], [ADMIN_TAGS[0]])).toBe(false);
    expect(sameSettingValue([...ADMIN_TAGS].reverse(), ADMIN_TAGS)).toBe(false);
    expect(sameSettingValue([], [])).toBe(true);
  });

  it('still compares lists of strings', () => {
    expect(sameSettingValue(['delete', 'spam'], ['delete', 'spam'])).toBe(true);
    expect(sameSettingValue(['delete', 'spam'], ['spam', 'delete'])).toBe(false);
  });

  it('lets a stored tag list count as chosen when it differs from the built-in one', () => {
    expect(legacyExplicitSettings({ emailKeywords: ADMIN_TAGS })).toEqual(['emailKeywords']);
    expect(legacyExplicitSettings({ emailKeywords: SEVEN })).toEqual([]);
  });
});

describe('tags stored by earlier builds', () => {
  it('keeps the seven tags of local state from version 16, whatever the admin default', () => {
    const migrated = migrateSettings(
      { emailKeywords: SEVEN, explicitSettings: ['density'], preferredIdentityIds: {}, allMailFolderIds: {} },
      16,
    );
    expect(migrated.explicitSettings).toEqual(['density', 'emailKeywords']);
    expect(migrated.emailKeywordsChoiceTracked).toBe(true);
    expect(migrated.emailKeywords).toEqual(SEVEN);

    useSettingsStore.setState({ emailKeywords: migrated.emailKeywords, explicitSettings: migrated.explicitSettings });
    loadPolicy({ defaults: { emailKeywords: ADMIN_TAGS } });
    expect(settings().emailKeywords).toEqual(SEVEN);
  });

  it('keeps no tags for a version 16 user who deleted them all, whatever the admin default', () => {
    const migrated = migrateSettings({ emailKeywords: [], explicitSettings: [], preferredIdentityIds: {}, allMailFolderIds: {} }, 16);
    expect(migrated.explicitSettings).toEqual(['emailKeywords']);

    useSettingsStore.setState({ emailKeywords: migrated.emailKeywords, explicitSettings: migrated.explicitSettings });
    loadPolicy({ defaults: { emailKeywords: ADMIN_TAGS } });
    expect(settings().emailKeywords).toEqual([]);
    loadPolicy({ defaults: {} });
    expect(settings().emailKeywords).toEqual([]);
  });

  it('marks nothing for local state from version 16 without a tag list', () => {
    const migrated = migrateSettings({ explicitSettings: [], preferredIdentityIds: {}, allMailFolderIds: {} }, 16);
    expect(migrated.explicitSettings).toEqual([]);
    expect(migrated.emailKeywordsChoiceTracked).toBe(true);
  });

  it('counts the tags of an old blob with explicitSettings as chosen', () => {
    const blob: Record<string, unknown> = { emailKeywords: SEVEN, explicitSettings: ['density'] };
    migrateUntrackedKeywords(blob);
    expect(blob.explicitSettings).toEqual(['density', 'emailKeywords']);
    expect(blob.emailKeywordsChoiceTracked).toBe(true);
  });

  it('counts the tags of a blob from before explicitSettings as chosen', () => {
    // The untouched seven equal the built-in list, so only the marker step makes them chosen.
    const blob: Record<string, unknown> = { emailKeywords: SEVEN, density: 'compact', showSharedMailAccounts: true };
    migrateUntrackedKeywords(blob);
    expect(blob.explicitSettings).toEqual(['density', 'emailKeywords']);
  });

  it('leaves a blob from a build that records tag choices as it is', () => {
    const blob: Record<string, unknown> = { emailKeywords: ADMIN_TAGS, explicitSettings: [], emailKeywordsChoiceTracked: true };
    migrateUntrackedKeywords(blob);
    expect(blob.explicitSettings).toEqual([]);
  });

  it('keeps the tags of an old server copy over the admin default, with or without explicitSettings', async () => {
    loadPolicy({ defaults: { emailKeywords: ADMIN_TAGS } });
    serverFiles['a@example.com'] = { emailKeywords: SEVEN, explicitSettings: [] };
    await signIn('a@example.com');
    expect(settings().emailKeywords).toEqual(SEVEN);
    expect(settings().explicitSettings).toContain('emailKeywords');

    useSettingsStore.getState().disableSync();
    serverFiles['b@example.com'] = { emailKeywords: SEVEN, fontSize: 'large' };
    await signIn('b@example.com');
    expect(settings().emailKeywords).toEqual(SEVEN);
    expect(settings().fontSize).toBe('large');
  });

  it('applies the admin default over a new server copy whose tags were never chosen', async () => {
    loadPolicy({ defaults: { emailKeywords: ADMIN_TAGS } });
    serverFiles['a@example.com'] = { emailKeywords: [], explicitSettings: [], emailKeywordsChoiceTracked: true };
    await signIn('a@example.com');
    expect(settings().emailKeywords).toEqual(ADMIN_TAGS);
  });

  it('keeps the tags of an old export file on import', () => {
    loadPolicy({ defaults: { emailKeywords: ADMIN_TAGS } });
    expect(settings().importSettings(JSON.stringify({ emailKeywords: SEVEN }))).toBe(true);
    expect(settings().emailKeywords).toEqual(SEVEN);
  });
});
