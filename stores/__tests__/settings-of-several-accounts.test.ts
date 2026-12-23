import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mergeStoredTemplates } from '@/lib/template-merge';
import { useAccountStore } from '../account-store';
import { useSettingsStore } from '../settings-store';
import { useTemplateStore } from '../template-store';
import { resumeSettingsSync } from '../auth/identities';

// Two logins with settings sync on, in one tab and in two: each one's
// settings and templates go to its own server copy only.

const apiFetch = vi.hoisted(() => vi.fn());
vi.mock('@/lib/browser-navigation', () => ({ apiFetch }));
vi.mock('@/hooks/use-config', () => ({
  fetchConfig: async () => ({ settingsSyncEnabled: true }),
  getCachedConfig: () => ({ settingsSyncEnabled: true }),
}));

const SERVER = 'https://mail.x.org';
const A = { id: 'a@x.org@mail.x.org', username: 'a@x.org', serverUrl: SERVER };
const B = { id: 'b@x.org@mail.x.org', username: 'b@x.org', serverUrl: SERVER };
type Account = typeof A;
type Blob = Record<string, unknown>;

const template = (id: string) => ({
  id, name: id, subject: '', body: id, category: '', isFavorite: false,
  createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z',
});

let server: Record<string, Blob>;
/** The next settings answer for a login waits for this. */
let waits: Record<string, Promise<void> | undefined>;

apiFetch.mockImplementation(async (_url: string, init?: RequestInit) => {
  const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } });
  if (init?.method === 'POST') {
    const { username, settings } = JSON.parse(init.body as string);
    server[username] = mergeStoredTemplates(server[username], settings);
    return json({ ok: true });
  }
  const username = (init!.headers as Record<string, string>)['x-settings-username'];
  const answer = structuredClone(server[username]);
  await waits[username];
  return json({ settings: answer });
});

const settings = () => useSettingsStore.getState();
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));
const storedTemplates = (account: Account) => (server[account.username].templates as { id: string }[]).map((t) => t.id);
const shownTemplates = () => useTemplateStore.getState().templates.map((t) => t.id);

/** What a switch does with the settings (stores/auth/account-switch.ts). */
async function switchTo(account: Account): Promise<void> {
  await settings().flushSync();
  settings().disableSync();
  useAccountStore.setState({ activeAccountId: account.id });
  resumeSettingsSync((() => {}) as never, account);
  await settle();
}

function held(account: Account): () => void {
  let go!: () => void;
  waits[account.username] = new Promise((resolve) => { go = resolve; });
  return go;
}

const storageHeard = (key: string) =>
  window.dispatchEvent(new StorageEvent('storage', { key, newValue: localStorage.getItem(key), storageArea: localStorage }));
const templateStorage = (...ids: string[]) =>
  JSON.stringify({ state: { templates: ids.map(template), recentTemplateIds: [], deletedTemplateIds: {} }, version: 1 });

beforeEach(() => {
  localStorage.clear();
  waits = {};
  server = {
    'a@x.org': { trustedSenders: ['boss@a.org'], sendDelaySeconds: 5, templates: [template('ta')], deletedTemplateIds: {} },
    'b@x.org': { trustedSenders: ['doctor@clinic.example'], subAddressDelimiter: '-', templates: [template('tb')], deletedTemplateIds: {} },
  };
  useAccountStore.setState({ accounts: [A, B] as never });
});
afterEach(() => settings().disableSync());

describe('settings and templates of two accounts', () => {
  it.each(['the first answer comes last', 'the first answer comes first'])('stay apart on a quick switch and back (%s)', async (order) => {
    await switchTo(A);
    const answerB = held(B);
    await switchTo(B);
    const answerA = held(A);
    await switchTo(A);
    const steps = order.endsWith('last') ? [answerA, answerB] : [answerB, answerA];
    for (const answer of steps) { answer(); await settle(); }

    expect(shownTemplates()).toEqual(['ta']);
    expect(settings().trustedSenders).toEqual(['boss@a.org']);
    // An edit made now is this account's.
    settings().updateSetting('sendDelaySeconds', 10);
    await settings().flushSync();
    expect(storedTemplates(A)).toEqual(['ta']);
    expect(server['a@x.org']).toMatchObject({ sendDelaySeconds: 10 });
    expect(server['a@x.org'].subAddressDelimiter).not.toBe('-');
    expect(server['b@x.org'].sendDelaySeconds).not.toBe(10);
  });

  it('leave a tab alone when another tab opens the other account', async () => {
    await switchTo(A);
    // The other tab loaded B: storage is B's now.
    localStorage.setItem('settings-sync-owner', B.id);
    localStorage.setItem('template-storage', templateStorage('tb'));
    storageHeard('template-storage');
    await settle();
    expect(shownTemplates()).toEqual(['ta']);

    settings().updateSetting('sendDelaySeconds', 10);
    await settings().flushSync();
    expect(storedTemplates(A)).toEqual(['ta']);
    // This tab wrote last: what the browser keeps is its account's as a whole.
    expect(localStorage.getItem('settings-sync-owner')).toBe(A.id);
    expect(JSON.parse(localStorage.getItem('template-storage')!).state.templates.map((t: { id: string }) => t.id)).toEqual(['ta']);
  });

  it('change times of one account are not sent with the other\'s settings', async () => {
    await switchTo(A);
    localStorage.setItem('settings-sync-owner', B.id);
    const stampsOfB = JSON.stringify({ stamps: { showPreview: 4_000_000_000_000 }, dirty: { showPreview: 4_000_000_000_000 } });
    localStorage.setItem('settings-sync-stamps', stampsOfB);
    settings().updateSetting('sendDelaySeconds', 10);
    await settings().flushSync();
    const stamps = server['a@x.org'].settingsModifiedAt as Record<string, number>;
    expect(stamps.showPreview).toBeUndefined();
    expect(stamps.sendDelaySeconds).toBeGreaterThan(0);
  });

  it('two tabs on one account see each other\'s templates', async () => {
    await switchTo(A);
    localStorage.setItem('template-storage', templateStorage('ta', 'made-in-the-other-tab'));
    storageHeard('template-storage');
    await settle();
    expect(shownTemplates()).toEqual(['ta', 'made-in-the-other-tab']);
  });

  it('an answer that comes after everyone signed out changes nothing', async () => {
    await switchTo(A);
    const answerB = held(B);
    await switchTo(B);
    settings().disableSync();
    settings().forgetSyncedSettings();
    useAccountStore.setState({ activeAccountId: null });
    answerB();
    await settle();
    expect(shownTemplates()).toEqual([]);
    expect(settings().trustedSenders).toEqual([]);
    settings().updateSetting('sendDelaySeconds', 10);
    await settings().flushSync();
    expect(server['b@x.org'].sendDelaySeconds).toBeUndefined();
  });
});
