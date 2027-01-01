import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { addOwnTag, changeOwnTags } from '@/stores/own-tags';
import { startOwnTags } from '@/stores/own-tags-sync';

const apiFetch = vi.hoisted(() => vi.fn());
vi.mock('@/lib/browser-navigation', () => ({ apiFetch }));

import { useSettingsStore } from '../settings-store';
import { usePolicyStore } from '../policy-store';
import { useTemplateStore } from '../template-store';
import { useCalendarStore } from '../calendar-store';
import { useContactStore } from '../contact-store';
import { DEFAULT_KEYWORDS } from '../settings-keywords';
import { clearAllHooks, settingsHooks } from '@/lib/plugin-hooks';
import type { IJMAPClient } from '@/lib/jmap/client-interface';
import { DEFAULT_POLICY, type SettingsPolicy } from '@/lib/admin/types';

// Almost every component reads this store, and the mail page has no render
// budget to spare. These record, for the main actions, how often subscribers
// hear about a change, which top-level keys change identity each time, and
// how often the persisted copy is written. A change to any of them shows up
// as more renders.

type Notice = string[];

const initial = useSettingsStore.getState();

function changedKeys(state: object, prev: object): string[] {
  const keys = new Set([...Object.keys(state), ...Object.keys(prev)]);
  return [...keys]
    .filter((key) => (state as Record<string, unknown>)[key] !== (prev as Record<string, unknown>)[key])
    .sort();
}

async function record(action: () => unknown): Promise<{ notices: Notice[]; writes: number }> {
  const notices: Notice[] = [];
  const unsubscribe = useSettingsStore.subscribe((state, prev) => {
    notices.push(changedKeys(state, prev));
  });
  const setItem = vi.spyOn(Storage.prototype, 'setItem');
  try {
    await action();
  } finally {
    unsubscribe();
  }
  const writes = setItem.mock.calls.filter(([key]) => key === 'settings-storage').length;
  setItem.mockRestore();
  return { notices, writes };
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

function loadPolicy(patch: Partial<SettingsPolicy>) {
  usePolicyStore.setState({ policy: { ...DEFAULT_POLICY, ...patch }, loaded: true });
}

beforeEach(() => {
  apiFetch.mockReset();
  apiFetch.mockResolvedValue(json({ ok: true }));
  usePolicyStore.setState({ policy: { ...DEFAULT_POLICY }, loaded: false });
  useSettingsStore.getState().disableSync();
  useSettingsStore.setState(initial, true);
  useTemplateStore.setState({ templates: [], recentTemplateIds: [], deletedTemplateIds: {} });
  useCalendarStore.setState({ icalSubscriptions: [], deletedSubscriptionIds: {} });
  // After the resets: putting the state back stamps the keys it changes.
  localStorage.clear();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('settings store notifications', () => {
  it('changing one setting notifies twice: the value, then its chosen mark', async () => {
    const result = await record(() => useSettingsStore.getState().updateSetting('sendDelaySeconds', 10));
    expect(result).toEqual({
      notices: [['sendDelaySeconds'], ['explicitSettings']],
      writes: 2,
    });
  });

  it('changing a setting already chosen notifies once', async () => {
    useSettingsStore.getState().updateSetting('showPreview', false);
    const result = await record(() => useSettingsStore.getState().updateSetting('showPreview', true));
    expect(result).toEqual({ notices: [['showPreview']], writes: 1 });
  });

  it('an internal write skips the chosen mark', async () => {
    const result = await record(() => useSettingsStore.getState().updateSetting('density', 'compact', { internal: true }));
    expect(result).toEqual({ notices: [['density']], writes: 1 });
  });

  it('adding a tag changes the list and its chosen mark in one write', async () => {
    const result = await record(() =>
      addOwnTag({ id: 'work', label: 'Work', color: 'blue' }));
    expect(result).toEqual({ notices: [['emailKeywords', 'explicitSettings']], writes: 1 });
  });

  it('a trusted sender writes the list once', async () => {
    const result = await record(() => useSettingsStore.getState().addTrustedSender('Ann <ANN@example.com>'));
    expect(result).toEqual({ notices: [['trustedSenders']], writes: 1 });
    const again = await record(() => useSettingsStore.getState().addTrustedSender('ann@example.com'));
    expect(again).toEqual({ notices: [], writes: 0 });
  });

  it('a policy with defaults writes once, with only the keys it changes', async () => {
    const result = await record(() =>
      loadPolicy({ defaults: { showSharedMailAccounts: false, showPreview: true, sendDelaySeconds: 10 } }));
    expect(result).toEqual({ notices: [['sendDelaySeconds', 'showSharedMailAccounts']], writes: 1 });
  });

  it('a policy that changes nothing does not notify', async () => {
    const result = await record(() => loadPolicy({ defaults: { showPreview: true } }));
    expect(result).toEqual({ notices: [], writes: 0 });
  });

  it('a policy that stops imposing a value writes the release and the new values separately', async () => {
    loadPolicy({ defaults: { showSharedMailAccounts: false } });
    const result = await record(() => loadPolicy({ defaults: { sendDelaySeconds: 10 } }));
    expect(result).toEqual({
      notices: [['showSharedMailAccounts'], ['sendDelaySeconds']],
      writes: 2,
    });
  });

  it('a server copy notifies once per setting it takes, then for the chosen marks', async () => {
    const blob = JSON.stringify({
      sendDelaySeconds: 30,
      showPreview: false,
      density: 'compact',
      emailsPerPage: 50,
      explicitSettings: ['sendDelaySeconds', 'showPreview'],
    });
    const result = await record(() =>
      useSettingsStore.getState().importSettings(blob, { serverAccountId: 'acc-1' }));
    expect(result).toMatchInlineSnapshot(`
      {
        "notices": [
          [
            "sendDelaySeconds",
          ],
          [
            "showPreview",
          ],
          [
            "density",
          ],
          [],
          [
            "explicitSettings",
          ],
        ],
        "writes": 5,
      }
    `);
  });

  it('a load from the server notifies as the import does', async () => {
    apiFetch.mockImplementation(async (_url: string, init?: RequestInit) => {
      if (init?.method === 'POST') return json({ ok: true });
      return json({
        settings: {
          sendDelaySeconds: 30,
          showPreview: false,
          preferredIdentityIds: { other: 'id-1' },
          explicitSettings: ['sendDelaySeconds', 'showPreview'],
        },
      });
    });
    const result = await record(() =>
      useSettingsStore.getState().loadFromServer('a@example.com', 'https://mail.example.com'));
    expect(result).toMatchInlineSnapshot(`
      {
        "notices": [
          [
            "sendDelaySeconds",
          ],
          [
            "showPreview",
          ],
          [
            "preferredIdentityIds",
          ],
          [
            "explicitSettings",
          ],
        ],
        "writes": 4,
      }
    `);
  });

  it('settings from the account metadata write once', async () => {
    const result = await record(() =>
      useSettingsStore.getState().applyMetadataSettings({ showPreview: false }, ['density'], { showPreview: 5 }));
    expect(result).toMatchInlineSnapshot(`
      {
        "notices": [
          [
            "explicitSettings",
            "showPreview",
          ],
        ],
        "writes": 1,
      }
    `);
  });

  it('loading the stored copy notifies once with what it restores', async () => {
    localStorage.setItem('settings-storage', JSON.stringify({
      state: { sendDelaySeconds: 30, showPreview: false, explicitSettings: ['sendDelaySeconds'] },
      version: useSettingsStore.persist.getOptions().version,
    }));
    const result = await record(() => useSettingsStore.persist.rehydrate());
    expect(result).toMatchInlineSnapshot(`
      {
        "notices": [
          [
            "explicitSettings",
            "sendDelaySeconds",
            "showPreview",
          ],
        ],
        "writes": 0,
      }
    `);
  });

  it('loading a stored copy from before 1.10.0 notifies once and writes the defaults back', async () => {
    localStorage.setItem('settings-storage', JSON.stringify({
      state: { listDensity: 'compact', sendDelaySeconds: 0, tintListRowsByTag: true, emailKeywords: [] },
      version: 1,
    }));
    const result = await record(() => useSettingsStore.persist.rehydrate());
    expect(result).toMatchInlineSnapshot(`
      {
        "notices": [
          [],
        ],
        "writes": 1,
      }
    `);
  });

  it('a reset to defaults writes the defaults, then the policy', async () => {
    loadPolicy({ defaults: { showSharedMailAccounts: false } });
    useSettingsStore.getState().updateSetting('sendDelaySeconds', 30);
    const result = await record(() => useSettingsStore.getState().resetToDefaults());
    expect(result).toMatchInlineSnapshot(`
      {
        "notices": [
          [
            "birthdayAddressBooks",
            "calendarVisibility",
            "customUnifiedFolders",
            "explicitSettings",
            "favoriteFolderNames",
            "favoriteFolders",
            "messageListOrder",
            "notificationMutes",
            "proofreadingNoticeSeen",
            "proofreadingPlugins",
            "sendDelaySeconds",
            "showSharedMailAccounts",
            "tableColumns",
          ],
          [
            "showSharedMailAccounts",
          ],
        ],
        "writes": 2,
      }
    `);
  });

  it('resetting one setting writes it and its chosen mark together', async () => {
    useSettingsStore.getState().updateSetting('sendDelaySeconds', 30);
    const result = await record(() => useSettingsStore.getState().resetSettings(['sendDelaySeconds']));
    expect(result).toEqual({ notices: [['explicitSettings', 'sendDelaySeconds']], writes: 1 });
  });

  it('a pushed sync does not touch the state', async () => {
    useSettingsStore.getState().enableSync('a@example.com', 'https://mail.example.com');
    useSettingsStore.getState().updateSetting('sendDelaySeconds', 10);
    const result = await record(() => useSettingsStore.getState().flushSync());
    expect(result).toEqual({ notices: [], writes: 0 });
    expect(apiFetch).toHaveBeenCalledTimes(1);
  });

  it('a selector of an unchanged list keeps its identity across other changes', () => {
    const before = useSettingsStore.getState();
    useSettingsStore.getState().updateSetting('sendDelaySeconds', 10);
    loadPolicy({ defaults: { showSharedMailAccounts: false } });
    const after = useSettingsStore.getState();
    for (const key of ['emailKeywords', 'hoverActions', 'trustedSenders', 'sidebarApps', 'folderIcons', 'debugCategories', 'filesSettings', 'notificationMutes'] as const) {
      expect(after[key]).toBe(before[key]);
    }
    for (const [key, value] of Object.entries(before)) {
      if (typeof value === 'function') expect((after as unknown as Record<string, unknown>)[key]).toBe(value);
    }
  });
});

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('settings plugin hooks', () => {
  beforeEach(() => {
    apiFetch.mockReset();
    useSettingsStore.getState().disableSync();
    useSettingsStore.setState({
      sendDelaySeconds: 0,
      tourCompleted: false,
      trustedSenders: [],
      folderIcons: {},
      emailKeywords: [...DEFAULT_KEYWORDS],
      settingsSyncDisabled: false,
    });
  });

  afterEach(() => clearAllHooks());

  it('asks onBeforeSettingChange first and reports the change afterwards', async () => {
    const order: string[] = [];
    const before = vi.fn(() => { order.push(`before:${useSettingsStore.getState().sendDelaySeconds}`); return true; });
    const after = vi.fn(() => { order.push('after'); });
    settingsHooks.onBeforeSettingChange.register('test', before);
    settingsHooks.onSettingChange.register('test', after);

    useSettingsStore.getState().updateSetting('sendDelaySeconds', 30);
    await flush();

    expect(before).toHaveBeenCalledWith({ key: 'sendDelaySeconds', value: 30, previous: 0 });
    expect(after).toHaveBeenCalledTimes(1);
    expect(after).toHaveBeenCalledWith({ key: 'sendDelaySeconds', value: 30, previous: 0 });
    expect(order).toEqual(['before:0', 'after']);
    expect(useSettingsStore.getState().sendDelaySeconds).toBe(30);
  });

  it('keeps the old value when a plugin says no', async () => {
    const after = vi.fn();
    settingsHooks.onBeforeSettingChange.register('test', () => false);
    settingsHooks.onSettingChange.register('test', after);

    useSettingsStore.getState().updateSetting('sendDelaySeconds', 30);
    await flush();

    expect(useSettingsStore.getState().sendDelaySeconds).toBe(0);
    expect(after).not.toHaveBeenCalled();
  });

  it("shows the hooks the app's hover actions alone, and not a move of the other buttons (#2136)", async () => {
    const before = vi.fn(() => true);
    const after = vi.fn();
    settingsHooks.onBeforeSettingChange.register('test', before);
    settingsHooks.onSettingChange.register('test', after);
    useSettingsStore.setState({ hoverActions: ['delete', 'plugin:p:later', 'team'] });

    // Only the team and plugin buttons moved: nothing a plugin sees changed.
    useSettingsStore.getState().updateSetting('hoverActions', ['team', 'plugin:p:later', 'delete']);
    await flush();
    expect(before).not.toHaveBeenCalled();
    expect(after).not.toHaveBeenCalled();
    expect(useSettingsStore.getState().hoverActions).toEqual(['team', 'plugin:p:later', 'delete']);

    useSettingsStore.getState().updateSetting('hoverActions', ['team', 'star', 'plugin:p:later', 'delete']);
    await flush();
    expect(before).toHaveBeenCalledWith({ key: 'hoverActions', value: ['star', 'delete'], previous: ['delete'] });
    expect(after).toHaveBeenCalledWith({ key: 'hoverActions', value: ['star', 'delete'], previous: ['delete'] });
    expect(useSettingsStore.getState().hoverActions).toEqual(['team', 'star', 'plugin:p:later', 'delete']);

    // A reset the same: nothing when it only drops places, the actions alone otherwise.
    after.mockClear();
    useSettingsStore.setState({ hoverActions: ['plugin:p:later', 'delete', 'star', 'markRead', 'archive'] });
    useSettingsStore.getState().resetSettings(['hoverActions']);
    await flush();
    expect(after).not.toHaveBeenCalled();
    useSettingsStore.setState({ hoverActions: ['team', 'star'] });
    useSettingsStore.getState().resetSettings(['hoverActions']);
    await flush();
    expect(after).toHaveBeenCalledWith({ key: 'hoverActions', value: ['delete', 'star', 'markRead', 'archive'], previous: ['star'] });
  });

  it('lets no plugin hold up turning proofreading off, overall or for one plugin (#1397)', async () => {
    useSettingsStore.setState({ proofreading: true, proofreadingPlugins: {} });
    settingsHooks.onBeforeSettingChange.register('test', () => false);
    useSettingsStore.getState().updateSetting('proofreading', false);
    useSettingsStore.getState().updateSetting('proofreadingPlugins', { lt: false });
    expect(useSettingsStore.getState().proofreading).toBe(false);
    expect(useSettingsStore.getState().proofreadingPlugins).toEqual({ lt: false });
    // Turning it on still asks.
    useSettingsStore.getState().updateSetting('proofreading', true);
    await flush();
    expect(useSettingsStore.getState().proofreading).toBe(false);
  });

  it('applies synchronously when no plugin intercepts', () => {
    const after = vi.fn();
    settingsHooks.onSettingChange.register('test', after);
    useSettingsStore.getState().updateSetting('sendDelaySeconds', 10);
    expect(useSettingsStore.getState().sendDelaySeconds).toBe(10);
    expect(after).toHaveBeenCalledWith({ key: 'sendDelaySeconds', value: 10, previous: 0 });
  });

  it('leaves bookkeeping and internal writes out of the setting hooks', async () => {
    const before = vi.fn(() => false);
    const after = vi.fn();
    settingsHooks.onBeforeSettingChange.register('test', before);
    settingsHooks.onSettingChange.register('test', after);

    useSettingsStore.getState().updateSetting('tourCompleted', true);
    useSettingsStore.getState().updateSetting('sendDelaySeconds', 60, { internal: true });
    await flush();

    expect(useSettingsStore.getState().tourCompleted).toBe(true);
    expect(useSettingsStore.getState().sendDelaySeconds).toBe(60);
    expect(before).not.toHaveBeenCalled();
    expect(after).not.toHaveBeenCalled();
  });

  it('routes folder icon changes through the setting hooks', async () => {
    settingsHooks.onBeforeSettingChange.register('test', () => false);
    useSettingsStore.getState().setFolderIcon('mb1', 'Star');
    await flush();
    expect(useSettingsStore.getState().folderIcons).toEqual({});
  });

  it('reports export but not the sync snapshot', () => {
    const exported = vi.fn();
    settingsHooks.onSettingsExport.register('test', exported);

    useSettingsStore.getState().exportSettings({ forSync: true });
    expect(exported).not.toHaveBeenCalled();

    useSettingsStore.getState().exportSettings();
    expect(exported).toHaveBeenCalledTimes(1);
    const { keys } = exported.mock.calls[0][0] as { keys: string[] };
    expect(keys).toContain('sendDelaySeconds');
    expect(keys).toContain('theme');
  });

  it('reports a file import with the keys taken over, and not a failed one', () => {
    const imported = vi.fn();
    settingsHooks.onSettingsImport.register('test', imported);

    expect(useSettingsStore.getState().importSettings('not json')).toBe(false);
    expect(imported).not.toHaveBeenCalled();

    useSettingsStore.getState().importSettings(JSON.stringify({ sendDelaySeconds: 30, unknownKey: 1, proInterface: true }));
    expect(imported).toHaveBeenCalledTimes(1);
    expect(imported).toHaveBeenCalledWith({ keys: ['sendDelaySeconds'] });
  });

  it('reports a reset', () => {
    const reset = vi.fn();
    settingsHooks.onSettingsReset.register('test', reset);
    useSettingsStore.getState().resetToDefaults();
    expect(reset).toHaveBeenCalledWith({});
  });

  it('reports a pull from the server as a sync, not an import', async () => {
    const synced = vi.fn();
    const imported = vi.fn();
    settingsHooks.onSettingsSync.register('test', synced);
    settingsHooks.onSettingsImport.register('test', imported);
    apiFetch.mockResolvedValue(new Response(JSON.stringify({ settings: { sendDelaySeconds: 10 } }), { status: 200 }));

    await useSettingsStore.getState().loadFromServer('a@example.com', 'https://mail.example.com');

    expect(synced).toHaveBeenCalledWith({ direction: 'pulled' });
    expect(imported).not.toHaveBeenCalled();
  });

  it('reports a push only when the server accepted it', async () => {
    const synced = vi.fn();
    settingsHooks.onSettingsSync.register('test', synced);
    const settings = useSettingsStore.getState();
    settings.enableSync('a@example.com', 'https://mail.example.com');

    apiFetch.mockResolvedValueOnce(new Response(JSON.stringify({ error: 'nope' }), { status: 400 }));
    settings.updateSetting('sendDelaySeconds', 10);
    await useSettingsStore.getState().flushSync();
    expect(synced).not.toHaveBeenCalled();

    apiFetch.mockResolvedValueOnce(new Response(JSON.stringify({ ok: true }), { status: 200 }));
    useSettingsStore.getState().updateSetting('sendDelaySeconds', 30);
    await useSettingsStore.getState().flushSync();
    expect(synced).toHaveBeenCalledWith({ direction: 'pushed' });
  });

  it('reports tag definition changes as keyword views', () => {
    const changed = vi.fn();
    settingsHooks.onKeywordChange.register('test', changed);
    const stop = startOwnTags();
    addOwnTag({ id: 'work', label: 'Work', color: 'blue' });
    expect(changed).toHaveBeenCalledTimes(1);
    const { keywords } = changed.mock.calls[0][0] as { keywords: unknown[] };
    expect(keywords).toContainEqual({ id: 'work', name: 'Work', color: 'blue' });

    // Writing an identical list is no change.
    changeOwnTags((tags) => [...tags]);
    expect(changed).toHaveBeenCalledTimes(1);
    stop();
  });

  it('reports trusted senders added and removed, once each', () => {
    const changed = vi.fn();
    settingsHooks.onTrustedSenderChange.register('test', changed);
    const s = useSettingsStore.getState();
    s.addTrustedSender('Alice <Alice@Example.com>');
    s.addTrustedSender('alice@example.com');
    s.removeTrustedSender('alice@example.com');
    s.removeTrustedSender('alice@example.com');
    expect(changed.mock.calls).toEqual([
      [{ email: 'alice@example.com', trusted: true }],
      [{ email: 'alice@example.com', trusted: false }],
    ]);
  });

  it('reports trusted senders kept in the address book after the server stored them', async () => {
    const changed = vi.fn();
    settingsHooks.onTrustedSenderChange.register('test', changed);
    useContactStore.setState({ trustedSendersBookId: 'book1', trustedSenderEmails: [] });
    const client = {
      createContact: vi.fn().mockRejectedValueOnce(new Error('down')).mockResolvedValue({ id: 'c1' }),
    } as unknown as IJMAPClient;

    await expect(useContactStore.getState().addToTrustedSendersBook(client, 'bob@example.com')).rejects.toThrow();
    expect(changed).not.toHaveBeenCalled();

    await useContactStore.getState().addToTrustedSendersBook(client, 'bob@example.com');
    expect(changed).toHaveBeenCalledWith({ email: 'bob@example.com', trusted: true });
  });
});
