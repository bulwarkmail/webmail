import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { shardKey, shardOf } from '@/lib/settings-metadata-sync';

// #1967: Lite has no /api/settings, so settings sync stays off there. The
// settings the mobile app shares still sync through the account's private
// Inbox metadata, on their own, for the browser's first login while it is
// the active one.

vi.setConfig({ testTimeout: 30_000 });
vi.mock('@/lib/lite', async (original) => ({ ...(await original<typeof import('@/lib/lite')>()), IS_LITE: true }));

const apiFetch = vi.hoisted(() => vi.fn());
vi.mock('@/lib/browser-navigation', () => ({ apiFetch }));

const USER = 'alice@example.org';
const SERVER = 'https://mail.example.org';

let entries: Record<string, unknown>;
let writes: Array<{ key: string; member?: string; value: unknown }>;

const client = {
  getAccountId: () => 'a1',
  advertisesPrivateBulwarkMetadata: () => true,
  getBulwarkMetadata: vi.fn(async () => structuredClone(entries)),
  updateBulwarkMetadata: vi.fn(async (_id: string, changes: Array<{ key: string; member?: string; value: unknown }>) => {
    for (const change of changes) {
      writes.push(change);
      if (change.member === undefined) entries[change.key] = structuredClone(change.value);
      else (entries[change.key] as Record<string, unknown>)[change.member] = structuredClone(change.value);
    }
    return { newState: `s${writes.length}` };
  }),
};

vi.mock('../auth-store', async () => {
  const { create } = await import('zustand');
  return { useAuthStore: create(() => ({ client: null as unknown, isAuthenticated: false, username: null as string | null, serverUrl: null as string | null })) };
});
vi.mock('../account-store', async () => {
  const { create } = await import('zustand');
  return {
    useAccountStore: create(() => ({
      accounts: [{ id: 'first', username: USER, serverUrl: SERVER }, { id: 'second', username: 'bob@example.org', serverUrl: SERVER }],
      activeAccountId: 'first' as string | null,
    })),
  };
});

type Modules = {
  settings: typeof import('../settings-store');
  sync: typeof import('../settings-metadata-sync');
  auth: typeof import('../auth-store');
  accounts: typeof import('../account-store');
};
let m: Modules;

async function load(): Promise<Modules> {
  vi.resetModules();
  const settings = await import('../settings-store');
  const sync = await import('../settings-metadata-sync');
  const auth = await import('../auth-store');
  const accounts = await import('../account-store');
  const policy = await import('../policy-store');
  sync.startSettingsMetadataSync();
  policy.usePolicyStore.setState({ loaded: true });
  return { settings, sync, auth, accounts };
}

/** Signs in as Lite does: no settings load, no enableSync. */
function signIn() {
  m.auth.useAuthStore.setState({ client: client as never, isAuthenticated: true, username: USER, serverUrl: SERVER });
}

/** Lets the rounds the sync asked for run. */
async function settle() {
  await vi.advanceTimersByTimeAsync(2500);
  await m.sync.runSettingsMetadataRoundForTests();
}

const shard = (name: string) => (entries[shardKey(shardOf(name))] ?? {}) as Record<string, { v?: unknown; at: number }>;

beforeEach(async () => {
  localStorage.clear();
  entries = {};
  writes = [];
  apiFetch.mockReset();
  client.getBulwarkMetadata.mockClear();
  client.updateBulwarkMetadata.mockClear();
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  m = await load();
});

afterEach(() => {
  // This test's modules stay subscribed: signed out, they leave the next test alone.
  m.auth.useAuthStore.setState({ client: null, isAuthenticated: false, username: null, serverUrl: null });
  m.sync.resetSettingsMetadataSyncForTests();
  vi.useRealTimers();
});

describe('Lite settings in the account metadata (#1967)', () => {
  it('takes a setting the app changed once signed in, without /api/settings', async () => {
    const at = Date.now() + 60_000;
    entries[shardKey(shardOf('signaturePosition'))] = { signaturePosition: { v: 'above_quote', at } };
    signIn();
    await settle();

    expect(m.settings.useSettingsStore.getState().signaturePosition).toBe('above_quote');
    expect(m.sync.useSettingsMetadataSyncStore.getState().status).toBe('synced');
    expect(JSON.parse(localStorage.getItem('settings-sync-stamps') ?? '{}').stamps?.signaturePosition).toBe(at);
    expect(apiFetch).not.toHaveBeenCalled();
  });

  it('sends a change made in Lite to the account for the app', async () => {
    signIn();
    await settle();
    m.settings.useSettingsStore.getState().updateSetting('showPreview', false);
    await settle();

    expect(shard('showPreview').showPreview?.v).toBe(false);
    expect(apiFetch).not.toHaveBeenCalled();
  });

  it('leaves settings the app does not have out of the account', async () => {
    signIn();
    await settle();
    const store = m.settings.useSettingsStore;
    store.getState().updateSetting('markReadOnReply', !store.getState().markReadOnReply);
    store.getState().updateSetting('showPreview', false);
    await settle();
    expect(shard('showPreview').showPreview?.v).toBe(false);
    expect(JSON.stringify(entries)).not.toContain('markReadOnReply');
  });

  it('does nothing while signed out', async () => {
    await settle();
    expect(client.getBulwarkMetadata).not.toHaveBeenCalled();
    expect(m.sync.useSettingsMetadataSyncStore.getState().status).toBe('off');
  });

  it('keeps another login of the browser out of it', async () => {
    m.accounts.useAccountStore.setState({ activeAccountId: 'second' });
    m.auth.useAuthStore.setState({ client: client as never, isAuthenticated: true, username: 'bob@example.org', serverUrl: SERVER });
    m.settings.useSettingsStore.getState().updateSetting('showPreview', false);
    await settle();
    expect(client.getBulwarkMetadata).not.toHaveBeenCalled();
    expect(writes).toEqual([]);
  });
});
