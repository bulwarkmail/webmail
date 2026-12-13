import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const apiFetch = vi.hoisted(() => vi.fn());
vi.mock('@/lib/browser-navigation', () => ({ apiFetch }));

import { useSettingsStore } from '../settings-store';
import { usePolicyStore } from '../policy-store';
import { useTemplateStore } from '../template-store';
import { useCalendarStore } from '../calendar-store';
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
      useSettingsStore.getState().addKeyword({ id: 'work', label: 'Work', color: 'blue' }));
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
      version: 17,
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

  it('loading a stored copy from an old version notifies the same way', async () => {
    localStorage.setItem('settings-storage', JSON.stringify({
      state: { listDensity: 'compact', sendDelaySeconds: 0, tintListRowsByTag: true, emailKeywords: [] },
      version: 1,
    }));
    const result = await record(() => useSettingsStore.persist.rehydrate());
    expect(result).toMatchInlineSnapshot(`
      {
        "notices": [
          [
            "allMailFolderIds",
            "density",
            "emailKeywords",
            "explicitSettings",
            "preferredIdentityIds",
          ],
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
            "calendarVisibility",
            "explicitSettings",
            "favoriteFolders",
            "messageListOrder",
            "notificationMutes",
            "proofreadingNoticeSeen",
            "proofreadingPlugins",
            "sendDelaySeconds",
            "showSharedMailAccounts",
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

  it('persists under the same key and version', () => {
    const options = useSettingsStore.persist.getOptions();
    expect(options.name).toBe('settings-storage');
    expect(options.version).toBe(17);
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
